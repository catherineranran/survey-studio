// Plays a video in a VR headset (WebXR immersive-vr) on a Dome, and records what a video
// question records (seconds played, the end, where the respondent looked each second) plus
// what only a headset can tell: time in VR, how often they left it, how far the head moved.
//
// Entering VR shows a short countdown, then the video plays once, without controls. Leaving
// VR (or taking the headset off) pauses it; entering again counts down and goes on from
// there. At the end a panel asks the respondent to take the headset off, and VR closes.

import { Dome, mul4, poseY, withoutMove, type DomePicture } from './dome';

export type HeadsetPhase = 'idle' | 'starting' | 'countdown' | 'playing' | 'held' | 'tap' | 'paused' | 'outro' | 'done';

export interface HeadsetTexts {
  startsIn: (n: number) => string;
  startsHint: string;
  tap: string;
  ended: string[];
}

export interface HeadsetLog {
  /** Seconds of the video played. */
  sec: number;
  end: boolean;
  /** Where the respondent looked in each second of the video: [yaw > 0 right, pitch > 0 up] in degrees. */
  look: ([number, number] | null)[];
  /** Seconds in VR while the video played. */
  vrSec: number;
  /** How often the respondent left VR (or took the headset off) after the video had started. */
  exits: number;
  /** How far the head moved while the video played, in metres (its position sampled 10 times a second). */
  travel: number;
  /** The furthest the head got from where it was when the picture was placed, in metres. */
  offset: number;
  started?: string;
  ended?: string;
  depth: boolean;
}

/* Minimal WebXR types (TypeScript's DOM library doesn't have them). */
interface XRQuat {
  x: number;
  y: number;
  z: number;
  w: number;
}
interface XRPoseLike {
  transform: { position: { x: number; y: number; z: number }; orientation: XRQuat; matrix: Float32Array; inverse: { matrix: Float32Array } };
}
interface XRViewLike extends XRPoseLike {
  projectionMatrix: Float32Array;
}
interface XRViewerPoseLike extends XRPoseLike {
  views: XRViewLike[];
}
interface XRFrameLike {
  session: XRSessionLike;
  getViewerPose(space: unknown): XRViewerPoseLike | null;
}
interface XRSessionLike extends EventTarget {
  visibilityState?: string;
  renderState: { baseLayer?: { framebuffer: WebGLFramebuffer | null; getViewport(v: XRViewLike): { x: number; y: number; width: number; height: number } | null } };
  updateRenderState(s: { baseLayer: unknown }): void;
  requestReferenceSpace(type: string): Promise<EventTarget>;
  requestAnimationFrame(cb: (t: number, f: XRFrameLike) => void): number;
  end(): Promise<void>;
}
interface XRSystemLike {
  isSessionSupported(mode: string): Promise<boolean>;
  requestSession(mode: string, init?: unknown): Promise<XRSessionLike>;
}
type XRWebGLLayerCtor = new (s: XRSessionLike, gl: WebGL2RenderingContext, o?: unknown) => unknown;

const xrSystem = (): XRSystemLike | null => (typeof navigator !== 'undefined' ? ((navigator as unknown as { xr?: XRSystemLike }).xr ?? null) : null);

/** Whether this browser can show VR (a headset's browser, or a computer with a headset attached). */
export async function vrSupported(): Promise<boolean> {
  const xr = xrSystem();
  if (!xr || typeof (window as unknown as { XRWebGLLayer?: unknown }).XRWebGLLayer !== 'function') return false;
  try {
    return await xr.isSessionSupported('immersive-vr');
  } catch {
    return false;
  }
}

const COUNTDOWN = 3;
const RESUME_COUNTDOWN = 2;
const OUTRO_MS = 6000;
const TRAVEL_STEP_MS = 100;
const round1 = (x: number) => Math.round(x * 10) / 10;
const round2 = (x: number) => Math.round(x * 100) / 100;

/** Yaw of the way a pose faces, > 0 to the left of −Z (as poseY turns). */
function facing(q: XRQuat): number {
  const bx = 2 * (q.w * q.y + q.x * q.z);
  const bz = 1 - 2 * (q.x * q.x + q.y * q.y);
  if (Math.hypot(bx, bz) > 0.2) return Math.atan2(bx, bz);
  return Math.atan2(2 * (q.w * q.y - q.x * q.z), 1 - 2 * (q.y * q.y + q.z * q.z));
}

/** Where a pose looks, relative to the dome's centre (turned by `yaw0`): [yaw > 0 right, pitch > 0 up] in degrees. */
export function lookAngles(q: XRQuat, yaw0: number): [number, number] {
  const fx = -2 * (q.w * q.y + q.x * q.z);
  const fy = 2 * (q.w * q.x - q.y * q.z);
  const fz = -1 + 2 * (q.x * q.x + q.y * q.y);
  const c = Math.cos(yaw0);
  const s = Math.sin(yaw0);
  const x = c * fx - s * fz;
  const z = s * fx + c * fz;
  return [round1((Math.atan2(x, -z) * 180) / Math.PI), round1((Math.asin(Math.max(-1, Math.min(1, fy))) * 180) / Math.PI)];
}

export class HeadsetPlayer {
  /** What has been recorded so far, unrounded (`log` rounds it). */
  private rec: HeadsetLog;
  private canvas = document.createElement('canvas');
  private gl: WebGL2RenderingContext;
  private dome: Dome;
  private session: XRSessionLike | null = null;
  private space: EventTarget | null = null;
  private anchor: { yaw: number; x: number; y: number; z: number } | null = null;
  private phase: HeadsetPhase = 'idle';
  private timer = 0;
  private lastT = 0;
  private lastFrame = 0;
  private lastPos: { x: number; y: number; z: number; t: number } | null = null;
  private fresh = true;
  private freshAt = 0;
  private useDepth: boolean;
  private disposed = false;
  private failed = false;

  constructor(
    private video: HTMLVideoElement,
    picture: DomePicture,
    depth: boolean,
    private texts: HeadsetTexts,
    private onPhase: (p: HeadsetPhase) => void,
    /** The video can't be shown at all (e.g. another site's file without permission). */
    private onError?: (message: string) => void,
  ) {
    const gl = this.canvas.getContext('webgl2', { xrCompatible: true, antialias: false, alpha: false } as WebGLContextAttributes);
    if (!gl) throw new Error('This browser can’t draw in VR (WebGL 2 is off or unavailable).');
    this.gl = gl;
    this.dome = new Dome(gl);
    this.dome.setPicture(picture);
    this.useDepth = depth && this.dome.hasDepth;
    const n = Number.isFinite(video.duration) && video.duration > 0 ? Math.ceil(video.duration) : 0;
    this.rec = { sec: 0, end: false, look: Array.from({ length: n }, () => null), vrSec: 0, exits: 0, travel: 0, offset: 0, depth: this.useDepth };
    video.addEventListener('timeupdate', this.onTime);
    video.addEventListener('ended', this.onEnded);
    this.watchFrames();
  }

  get current(): HeadsetPhase {
    return this.phase;
  }

  /** What has been recorded so far, rounded for the answer. */
  get log(): HeadsetLog {
    const r = this.rec;
    return { ...r, sec: round1(r.sec), vrSec: round1(r.vrSec), travel: round2(r.travel), offset: round2(r.offset), look: [...r.look] };
  }

  /** Enters VR. Call it from a click (browsers allow VR and sound only then). */
  async enter(): Promise<void> {
    if (this.session || this.phase === 'starting' || this.phase === 'done' || this.disposed || this.failed) return;
    const xr = xrSystem();
    if (!xr) throw new Error('This browser can’t show VR.');
    this.setPhase('starting');
    let session: XRSessionLike;
    try {
      session = await xr.requestSession('immersive-vr', { optionalFeatures: ['local'] });
    } catch (e) {
      this.setPhase(this.rec.started ? 'paused' : 'idle');
      throw e;
    }
    this.session = session;
    try {
      const gl = this.gl as WebGL2RenderingContext & { makeXRCompatible?: () => Promise<void> };
      if (gl.makeXRCompatible) await gl.makeXRCompatible();
      const Layer = (window as unknown as { XRWebGLLayer: XRWebGLLayerCtor }).XRWebGLLayer;
      session.updateRenderState({ baseLayer: new Layer(session, this.gl, { antialias: true }) });
      this.space = await session.requestReferenceSpace('local');
      this.space.addEventListener('reset', () => {
        this.anchor = null; // recentred: the picture faces the viewer again
      });
    } catch (e) {
      this.session = null;
      this.space = null;
      session.end().catch(() => {});
      this.setPhase(this.rec.started ? 'paused' : 'idle');
      throw e;
    }
    this.anchor = null;
    this.lastPos = null;
    session.addEventListener('end', this.onSessionEnd);
    session.addEventListener('visibilitychange', this.onVisibility);
    session.addEventListener('select', this.onSelect);
    session.requestAnimationFrame(this.frame);
    this.countdown(this.rec.started ? RESUME_COUNTDOWN : COUNTDOWN);
  }

  private fail(message: string) {
    if (this.failed) return;
    this.failed = true;
    clearTimeout(this.timer);
    this.video.pause();
    this.onError?.(message);
    this.leave();
  }

  /** Leaves VR (the video pauses). */
  leave() {
    this.session?.end().catch(() => {});
  }

  dispose() {
    this.disposed = true;
    clearTimeout(this.timer);
    this.leave();
    this.video.pause();
    this.video.removeEventListener('timeupdate', this.onTime);
    this.video.removeEventListener('ended', this.onEnded);
  }

  /* -------------------------------------------------------------- phases */

  private setPhase(p: HeadsetPhase) {
    this.phase = p;
    this.onPhase(p);
  }

  private countdown(n: number) {
    clearTimeout(this.timer);
    this.setPhase('countdown');
    const step = (k: number) => {
      if (this.phase !== 'countdown') return;
      if (k <= 0) return this.play();
      this.dome.setPanel([this.texts.startsIn(k), this.texts.startsHint]);
      this.timer = window.setTimeout(() => step(k - 1), 1000);
    };
    step(n);
  }

  private play() {
    this.dome.setPanel(null);
    this.video
      .play()
      .then(() => {
        if (!this.rec.started) this.rec.started = new Date().toISOString();
        this.setPhase('playing');
      })
      .catch(() => {
        // The browser wants a press first (sound needs one): the trigger starts it.
        this.dome.setPanel([this.texts.tap]);
        this.setPhase('tap');
      });
  }

  private onSelect = () => {
    if (this.phase === 'tap') this.play();
  };

  private onEnded = () => {
    this.rec.end = true;
    this.rec.ended = new Date().toISOString();
    if (!this.session) {
      this.setPhase('done');
      return;
    }
    this.dome.setPanel(this.texts.ended);
    this.setPhase('outro');
    this.timer = window.setTimeout(() => this.leave(), OUTRO_MS);
  };

  private onSessionEnd = () => {
    const was = this.phase;
    const s = this.session;
    s?.removeEventListener('end', this.onSessionEnd);
    s?.removeEventListener('visibilitychange', this.onVisibility);
    s?.removeEventListener('select', this.onSelect);
    this.session = null;
    this.space = null;
    clearTimeout(this.timer);
    this.dome.setPanel(null);
    if (this.rec.end) {
      this.setPhase('done');
      return;
    }
    this.video.pause();
    if (this.failed) {
      this.setPhase('idle');
      return;
    }
    // Leaving while the video was held (headset off, system menu) was counted then.
    if (this.rec.started && (was === 'playing' || was === 'countdown' || was === 'tap')) this.rec.exits++;
    this.setPhase(this.rec.started ? 'paused' : 'idle');
  };

  private onVisibility = () => {
    const v = this.session?.visibilityState;
    if (v === 'visible') {
      if (this.phase === 'held') this.countdown(RESUME_COUNTDOWN);
      return;
    }
    // Headset off, or the system menu over the picture: hold the video.
    if (this.phase === 'playing' || this.phase === 'countdown' || this.phase === 'tap') {
      clearTimeout(this.timer);
      if (this.rec.started) this.rec.exits++;
      this.video.pause();
      this.setPhase('held');
    }
  };

  /* -------------------------------------------------------------- recording */

  private onTime = () => {
    const t = this.video.currentTime;
    const d = t - this.lastT;
    if (d > 0 && d < 1.5) this.rec.sec += d; // normal playback; jumps and stalls don't count
    this.lastT = t;
  };

  private watchFrames() {
    const v = this.video as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number };
    if (!v.requestVideoFrameCallback) return; // then every frame is taken
    const next = () => {
      if (this.disposed) return;
      this.fresh = true;
      this.freshAt = performance.now();
      v.requestVideoFrameCallback!(next);
    };
    v.requestVideoFrameCallback(next);
  }

  /* -------------------------------------------------------------- drawing */

  private frame = (time: number, frame: XRFrameLike) => {
    const session = frame.session;
    if (session !== this.session) return;
    session.requestAnimationFrame(this.frame);
    const gl = this.gl;
    const layer = session.renderState.baseLayer;
    if (!layer || !this.space) return;
    gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const pose = frame.getViewerPose(this.space);
    if (!pose) return;
    const p = pose.transform.position;
    if (!this.anchor) this.anchor = { yaw: facing(pose.transform.orientation), x: p.x, y: p.y, z: p.z };
    const a = this.anchor;

    // A new video frame is taken when the video says it has one (requestVideoFrameCallback),
    // or every frame where that isn't available or has gone quiet while the video plays
    // (some browsers pause those callbacks during VR).
    const v = this.video as HTMLVideoElement & { requestVideoFrameCallback?: unknown };
    const quiet = !this.video.paused && performance.now() - this.freshAt > 250;
    if (this.video.readyState >= 2 && (this.fresh || !v.requestVideoFrameCallback || quiet)) {
      this.fresh = false;
      try {
        this.dome.upload(this.video);
      } catch (e) {
        // Another site's video without permission (CORS) can never be drawn: say so instead
        // of playing a black picture. Anything else: the next frame tries again.
        if ((e as { name?: string }).name === 'SecurityError') this.fail('The browser won’t show this video in VR: it comes from another website that doesn’t allow it.');
      }
    }

    const model = poseY(a.yaw, a.x, a.y, a.z);
    for (const view of pose.views) {
      const vp = layer.getViewport(view);
      if (!vp || !vp.width || !vp.height) continue;
      gl.viewport(vp.x, vp.y, vp.width, vp.height);
      const m = mul4(view.transform.inverse.matrix, model);
      this.dome.draw(view.projectionMatrix, this.useDepth ? m : withoutMove(m), this.useDepth);
    }

    // What the respondent does while the video plays.
    const dt = this.lastFrame ? Math.min(0.25, (time - this.lastFrame) / 1000) : 0;
    this.lastFrame = time;
    if (this.phase === 'playing' && !this.video.paused) {
      this.rec.vrSec += dt;
      const i = Math.floor(this.video.currentTime);
      if (i >= 0 && i < this.rec.look.length) this.rec.look[i] = lookAngles(pose.transform.orientation, a.yaw);
      this.rec.offset = Math.max(this.rec.offset, Math.hypot(p.x - a.x, p.y - a.y, p.z - a.z));
      // Head travel from positions 0.1 s apart, so tracking jitter between frames doesn't add up.
      const last = this.lastPos;
      if (!last) this.lastPos = { x: p.x, y: p.y, z: p.z, t: time };
      else if (time - last.t >= TRAVEL_STEP_MS) {
        this.rec.travel += Math.hypot(p.x - last.x, p.y - last.y, p.z - last.z);
        this.lastPos = { x: p.x, y: p.y, z: p.z, t: time };
      }
    } else this.lastPos = null;
  };
}
