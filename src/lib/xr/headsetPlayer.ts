// Plays a video in a VR headset (WebXR immersive-vr) on a Dome, and records what a video
// question records (seconds played, the end, where the respondent looked each second) plus
// what only a headset can tell: time in VR, how often they left it, how far the head moved.
//
// The virtual experimenter (experimenter.ts) works here as a lab assistant would. Entering VR
// starts a guided start, the same for everyone: sit down (when the headset knows where the
// floor is), look straight ahead (the picture is placed in that direction), and, until it has
// worked once, a sound check in which a recorded voice asks for a nod. Then a countdown, and
// the video plays once, without controls. While it plays, the experimenter keeps watch:
// leaving VR or taking the headset off holds the video, and so does a headset that lies
// perfectly still (nobody is wearing it; the video then goes back to where it was put
// down); looking away from the picture for a while brings up
// an arrow back to it; frame times, posture and holds are recorded. At the end a message (in
// view wherever they look) and the voice say what to do next, and VR closes. Re-entering VR after
// leaving only repeats "look straight ahead", then counts down and goes on from there.

import { Dome, mul4, poseY, withoutMove, type DomePicture } from './dome';
import { FrameMeter, Guide, STANDING_MIN, StillDetector, type GuidePanel, type GuideResult, type GuideStep, type VoiceLine } from './experimenter';

export type HeadsetPhase = 'idle' | 'starting' | 'guide' | 'countdown' | 'playing' | 'held' | 'tap' | 'paused' | 'outro' | 'done';

export interface HeadsetTexts {
  startsIn: (n: number) => string;
  startsHint: string;
  tap: string;
  ended: string[];
  /** The guided start's panels: a title line, then hints. */
  guide: Record<GuidePanel, string[]>;
  /** While the video is held because the headset lies still. */
  still: string[];
  /** Next to the arrow back to the picture. */
  lookBack: string;
}

export interface HeadsetOptions {
  /** The guided start before the first play; none: straight to the countdown. */
  steps?: GuideStep[];
  /** The voice recordings as fetched (decoded on entering VR). */
  voice?: Partial<Record<VoiceLine, ArrayBuffer>>;
  /** The guided start's step changed ('done' when it's over). */
  onGuide?: (step: GuideStep | 'done') => void;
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
  /** How the guided start before the first play went. */
  guide?: GuideResult;
  /** Frames per second drawn while the video played (median), the headset's rate, the share of seconds below 85 % of it, and the longest gap between frames (ms). */
  fps?: number | null;
  fpsRate?: number | null;
  fpsLow?: number | null;
  stallMs?: number | null;
  /** Seconds the video was held in VR (headset off, system menu, or lying still), and of these, lying still. */
  held: number;
  still: number;
  /** Seconds spent looking outside the picture, and times the arrow back appeared. */
  outside: number;
  cues: number;
  /** Median eye height above the floor while the video played (m), and seconds standing; null without a floor. */
  height?: number | null;
  stand: number | null;
}

/* Minimal WebXR types (TypeScript's DOM library doesn't have them). */
interface XRQuat {
  x: number;
  y: number;
  z: number;
  w: number;
}
interface XRVec {
  x: number;
  y: number;
  z: number;
}
interface XRPoseLike {
  transform: { position: XRVec; orientation: XRQuat; matrix: Float32Array; inverse: { matrix: Float32Array } };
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
  /** The display's frame rate, where the browser tells (Meta Quest Browser does). */
  frameRate?: number;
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
/** The end message shows at least this long, and until the voice has finished (but no longer than the second). */
const OUTRO_MS = 6000;
const OUTRO_MAX_MS = 25000;
const TRAVEL_STEP_MS = 100;
/** Seconds outside the picture before the arrow back appears, and how far past its edge counts as outside (°). */
const CUE_AFTER = 5;
const OUTSIDE_MARGIN = 10;
const round1 = (x: number) => Math.round(x * 10) / 10;
const round2 = (x: number) => Math.round(x * 100) / 100;
const deg = (r: number) => (r * 180) / Math.PI;

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

/** Yaw of the way a pose faces, > 0 to the left of −Z (as poseY turns). */
function facing(q: XRQuat): number {
  const bx = 2 * (q.w * q.y + q.x * q.z);
  const bz = 1 - 2 * (q.x * q.x + q.y * q.y);
  if (Math.hypot(bx, bz) > 0.2) return Math.atan2(bx, bz);
  return Math.atan2(2 * (q.w * q.y - q.x * q.z), 1 - 2 * (q.y * q.y + q.z * q.z));
}

/** How far a pose looks up (> 0) or down, in radians. */
function pitchOf(q: XRQuat): number {
  return Math.asin(Math.max(-1, Math.min(1, 2 * (q.w * q.x - q.y * q.z))));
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
  /** What has been recorded so far, unrounded (`log` rounds it and adds the summaries). */
  private rec: HeadsetLog;
  private canvas = document.createElement('canvas');
  private gl: WebGL2RenderingContext;
  private dome: Dome;
  private session: XRSessionLike | null = null;
  private space: EventTarget | null = null;
  /** Where the picture faces and its centre; null until placed (by the guided start, or on the first frame). */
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
  /** Half the picture's width (°). */
  private half: number;

  // The experimenter
  private floor = false;
  private rate: number | null = null;
  private guide: Guide | null = null;
  private guideSteps: GuideStep[] = [];
  private guideStep: GuideStep | 'done' | null = null;
  /** The headset went off during the guided start: start it again when it's back. */
  private guideBroken = false;
  private selected = false;
  private meter = new FrameMeter();
  private stillness = new StillDetector();
  private hold: { reason: 'hidden' | 'still'; at: number } | null = null;
  private outRun = 0;
  private cueSide = 0;
  private heights: number[] = [];
  private heightAt = 0;

  // The voice
  private audio: AudioContext | null = null;
  private voices: Partial<Record<VoiceLine, AudioBuffer>> = {};
  private voicesReady = false;
  private voicesLoading = false;
  private queue: VoiceLine[] = [];
  private speaking: AudioBufferSourceNode | null = null;

  constructor(
    private video: HTMLVideoElement,
    picture: DomePicture,
    depth: boolean,
    private texts: HeadsetTexts,
    private onPhase: (p: HeadsetPhase) => void,
    /** The video can't be shown at all (e.g. another site's file without permission). */
    private onError?: (message: string) => void,
    private opts: HeadsetOptions = {},
  ) {
    const gl = this.canvas.getContext('webgl2', { xrCompatible: true, antialias: false, alpha: false } as WebGLContextAttributes);
    if (!gl) throw new Error('This browser can’t draw in VR (WebGL 2 is off or unavailable).');
    this.gl = gl;
    this.dome = new Dome(gl);
    this.dome.setPicture(picture);
    this.useDepth = depth && this.dome.hasDepth;
    this.half = Math.min(180, (picture.span || 180) / 2);
    const n = Number.isFinite(video.duration) && video.duration > 0 ? Math.ceil(video.duration) : 0;
    this.rec = {
      sec: 0,
      end: false,
      look: Array.from({ length: n }, () => null),
      vrSec: 0,
      exits: 0,
      travel: 0,
      offset: 0,
      depth: this.useDepth,
      held: 0,
      still: 0,
      outside: 0,
      cues: 0,
      stand: 0,
    };
    video.addEventListener('timeupdate', this.onTime);
    video.addEventListener('ended', this.onEnded);
    this.watchFrames();
  }

  get current(): HeadsetPhase {
    return this.phase;
  }

  /** The video can't be shown at all (see onError). */
  get hasFailed(): boolean {
    return this.failed;
  }

  /** Why the video is held: the headset is off or shows its menu ('hidden'), or lies still. */
  get holdReason(): 'hidden' | 'still' | null {
    return this.hold?.reason ?? null;
  }

  /** What has been recorded so far, rounded for the answer. */
  get log(): HeadsetLog {
    const r = this.rec;
    const f = this.meter.summary(this.rate);
    const open = this.hold ? (performance.now() - this.hold.at) / 1000 : 0;
    return {
      ...r,
      sec: round1(r.sec),
      vrSec: round1(r.vrSec),
      travel: round2(r.travel),
      offset: round2(r.offset),
      look: [...r.look],
      guide: r.guide ? { ...r.guide } : undefined,
      fps: f.fps,
      fpsRate: f.rate,
      fpsLow: f.low,
      stallMs: f.worstMs,
      held: round1(r.held + open),
      still: round1(r.still + (this.hold?.reason === 'still' ? open : 0)),
      outside: round1(r.outside),
      height: this.heights.length ? round2(median(this.heights)) : null,
      stand: this.heights.length ? round1(r.stand ?? 0) : null,
    };
  }

  /** Enters VR. Call it from a click (browsers allow VR and sound only then). */
  async enter(): Promise<void> {
    if (this.session || this.phase === 'starting' || this.phase === 'done' || this.disposed || this.failed) return;
    const xr = xrSystem();
    if (!xr) throw new Error('This browser can’t show VR.');
    this.wakeAudio(); // still inside the click
    this.setPhase('starting');
    let session: XRSessionLike;
    try {
      session = await xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor'] });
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
      this.space = await this.referenceSpace(session);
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
    if (typeof session.frameRate === 'number' && session.frameRate > 0) this.rate = session.frameRate;
    session.addEventListener('end', this.onSessionEnd);
    session.addEventListener('visibilitychange', this.onVisibility);
    session.addEventListener('select', this.onSelect);
    session.requestAnimationFrame(this.frame);
    void this.loadVoices();
    this.startGuide(this.rec.started ? ['look'] : (this.opts.steps ?? []));
  }

  /** The floor as origin where the headset knows it (for the seated check), else where the head started. */
  private async referenceSpace(session: XRSessionLike): Promise<EventTarget> {
    try {
      const space = await session.requestReferenceSpace('local-floor');
      this.floor = true;
      return space;
    } catch {
      this.floor = false;
      return session.requestReferenceSpace('local');
    }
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
    this.hush();
    this.leave();
    this.video.pause();
    this.video.removeEventListener('timeupdate', this.onTime);
    this.video.removeEventListener('ended', this.onEnded);
    void this.audio?.close().catch(() => {});
    this.audio = null;
  }

  /* -------------------------------------------------------------- phases */

  private setPhase(p: HeadsetPhase) {
    this.phase = p;
    this.onPhase(p);
  }

  private startGuide(steps: GuideStep[]) {
    clearTimeout(this.timer);
    this.guideSteps = steps;
    this.guideBroken = false;
    if (!steps.length) {
      this.guide = null;
      this.countdown(this.rec.started ? RESUME_COUNTDOWN : COUNTDOWN);
      return;
    }
    this.guide = new Guide(steps, () => this.audioReady());
    this.guideStep = null;
    this.setPhase('guide');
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
    this.outRun = 0;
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
    else if (this.phase === 'guide') this.selected = true;
  };

  private onEnded = () => {
    this.rec.end = true;
    this.rec.ended = new Date().toISOString();
    this.showCue(0);
    if (!this.session) {
      this.setPhase('done');
      return;
    }
    this.dome.setHud(this.texts.ended);
    this.say('end');
    this.setPhase('outro');
    const since = performance.now();
    const close = () => {
      const speaking = !!this.speaking || this.queue.length > 0;
      if (speaking && performance.now() - since < OUTRO_MAX_MS) this.timer = window.setTimeout(close, 300);
      else this.leave();
    };
    this.timer = window.setTimeout(close, OUTRO_MS);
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
    this.dome.setHud(null);
    this.cueSide = 0;
    this.guide = null;
    this.endHold();
    this.meter.pause();
    if (this.rec.end) {
      this.setPhase('done');
      return;
    }
    this.hush();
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
      if (this.phase === 'held' && this.hold?.reason === 'hidden') this.resume();
      else if (this.phase === 'guide' && this.guideBroken) this.startGuide(this.guideSteps);
      return;
    }
    // Headset off, or the system menu over the picture.
    if (this.phase === 'guide') {
      this.guideBroken = true;
      this.hush();
      return;
    }
    if (this.phase === 'held' && this.hold?.reason === 'still') {
      // It was lying still and now sleeps: putting it on again wakes it and goes on.
      this.endHold();
      this.hold = { reason: 'hidden', at: performance.now() };
      this.dome.setHud(null);
      this.hush();
      return;
    }
    this.holdFor('hidden');
  };

  /** Holds the video: the headset is off or shows its menu ('hidden'), or lies still. */
  private holdFor(reason: 'hidden' | 'still') {
    if (!(this.phase === 'playing' || this.phase === 'countdown' || this.phase === 'tap')) return;
    clearTimeout(this.timer);
    if (this.rec.started && reason === 'hidden') this.rec.exits++;
    this.video.pause();
    this.meter.pause();
    this.showCue(0);
    this.hold = { reason, at: performance.now() };
    if (reason === 'still') {
      // Nobody watched while it lay there: go back to where it was put down.
      this.video.currentTime = Math.max(0, this.video.currentTime - this.stillness.windowMs / 1000);
      this.dome.setHud(this.texts.still);
      this.say('still');
    }
    this.setPhase('held');
  }

  /** Adds an ongoing hold's time to the record and ends it. */
  private endHold() {
    const h = this.hold;
    if (!h) return;
    const sec = (performance.now() - h.at) / 1000;
    this.rec.held += sec;
    if (h.reason === 'still') this.rec.still += sec;
    this.hold = null;
  }

  private resume() {
    this.endHold();
    this.stillness.reset();
    this.dome.setHud(null);
    this.hush();
    this.countdown(RESUME_COUNTDOWN);
  }

  /* -------------------------------------------------------------- the voice */

  /** An audio context, made while the click that enters VR still counts (browsers allow sound only then). */
  private wakeAudio() {
    if (this.audio) {
      void this.audio.resume().catch(() => {});
      return;
    }
    if (!this.opts.voice || !Object.keys(this.opts.voice).length) return;
    try {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      this.audio = new Ctx();
      void this.audio.resume().catch(() => {});
    } catch {
      this.audio = null;
    }
  }

  private async loadVoices() {
    const ctx = this.audio;
    if (!ctx || this.voicesReady || this.voicesLoading) return;
    this.voicesLoading = true;
    await Promise.all(
      Object.entries(this.opts.voice ?? {}).map(async ([line, data]) => {
        if (!data) return;
        try {
          this.voices[line as VoiceLine] = await ctx.decodeAudioData(data.slice(0));
        } catch {
          /* that line stays silent */
        }
      }),
    );
    this.voicesReady = true;
    this.voicesLoading = false;
    this.speakNext();
  }

  private audioReady(): boolean {
    return !!this.audio && this.audio.state === 'running' && this.voicesReady && Object.keys(this.voices).length > 0;
  }

  /** Says a line after the one playing, if any. */
  private say(line: VoiceLine) {
    if (!this.audio || (this.voicesReady && !this.voices[line])) return;
    this.queue.push(line);
    this.speakNext();
  }

  private speakNext() {
    if (this.speaking || !this.audio || !this.voicesReady) return;
    while (this.queue.length) {
      const buf = this.voices[this.queue.shift()!];
      if (!buf) continue;
      const src = this.audio.createBufferSource();
      src.buffer = buf;
      src.connect(this.audio.destination);
      src.onended = () => {
        if (this.speaking !== src) return;
        this.speaking = null;
        this.speakNext();
      };
      this.speaking = src;
      src.start();
      return;
    }
  }

  private hush() {
    this.queue = [];
    const s = this.speaking;
    this.speaking = null;
    try {
      s?.stop();
    } catch {
      /* had ended */
    }
  }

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

  /** One frame of the guided start: read the head, follow the steps, say and show what they ask. */
  private runGuide(p: XRVec, q: XRQuat, now: number) {
    const g = this.guide;
    if (!g || this.guideBroken) return;
    const v = g.update({ t: now, height: this.floor ? p.y : null, yaw: deg(facing(q)), pitch: deg(pitchOf(q)), select: this.selected, speaking: !!this.speaking || this.queue.length > 0 });
    this.selected = false;
    for (const line of v.say) this.say(line);
    if (v.front) this.anchor = { yaw: facing(q), x: p.x, y: p.y, z: p.z };
    if (v.step === 'done') this.rec.guide ??= g.result; // the first start's steps count (onGuide reads them)
    if (v.step !== this.guideStep) {
      this.guideStep = v.step;
      this.opts.onGuide?.(v.step);
    }
    if (v.step !== 'done') {
      this.dome.setHud(v.panel ? this.texts.guide[v.panel] : null, 'center', v.progress);
      return;
    }
    this.guide = null;
    this.dome.setHud(null);
    if (!this.anchor) this.anchor = { yaw: facing(q), x: p.x, y: p.y, z: p.z };
    if (!this.rec.started) this.say('start');
    this.countdown(this.rec.started ? RESUME_COUNTDOWN : COUNTDOWN);
  }

  /** The arrow back to the picture: −1 at the left, 1 at the right, 0 none. */
  private showCue(side: number) {
    if (side === this.cueSide) return;
    if (side && !this.cueSide) this.rec.cues++;
    this.cueSide = side;
    if (!side) this.outRun = 0;
    this.dome.setHud(side ? [this.texts.lookBack] : null, side < 0 ? 'left' : 'right');
  }

  /** What the experimenter keeps an eye on while the video plays. */
  private watch(p: XRVec, q: XRQuat, a: { yaw: number }, time: number, now: number, dt: number) {
    this.meter.feed(time);
    // Looking away from the picture: after a while, an arrow back to it.
    const [yaw] = lookAngles(q, a.yaw);
    const out = Math.abs(yaw) > this.half + OUTSIDE_MARGIN;
    if (out) {
      this.rec.outside += dt;
      this.outRun += dt;
    } else this.outRun = 0;
    this.showCue(out && this.outRun >= CUE_AFTER ? (yaw > 0 ? -1 : 1) : 0);
    // Posture, where the floor is known: eye height and time standing.
    if (this.floor && now - this.heightAt >= 100) {
      const step = this.heightAt ? Math.min(0.25, (now - this.heightAt) / 1000) : 0;
      this.heightAt = now;
      if (this.heights.length < 6000) this.heights.push(p.y);
      if (p.y >= STANDING_MIN) this.rec.stand = (this.rec.stand ?? 0) + step;
    }
    // A headset lying perfectly still isn't on anyone's head: hold the video until it moves.
    if (this.stillness.feed(p, deg(facing(q)), deg(pitchOf(q)), now)) this.holdFor('still');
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
    const q = pose.transform.orientation;
    const now = performance.now();
    if (this.phase === 'guide') this.runGuide(p, q, now);
    // Without a guided start (or after recentring), the picture faces where the head does.
    if (!this.anchor && this.phase !== 'guide') this.anchor = { yaw: facing(q), x: p.x, y: p.y, z: p.z };
    const a = this.anchor;

    // A new video frame is taken when the video says it has one (requestVideoFrameCallback),
    // or every frame where that isn't available or has gone quiet while the video plays
    // (some browsers pause those callbacks during VR).
    const v = this.video as HTMLVideoElement & { requestVideoFrameCallback?: unknown };
    const quiet = !this.video.paused && now - this.freshAt > 250;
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

    const model = a ? poseY(a.yaw, a.x, a.y, a.z) : null;
    for (const view of pose.views) {
      const vp = layer.getViewport(view);
      if (!vp || !vp.width || !vp.height) continue;
      gl.viewport(vp.x, vp.y, vp.width, vp.height);
      if (model) {
        const m = mul4(view.transform.inverse.matrix, model);
        this.dome.draw(view.projectionMatrix, this.useDepth ? m : withoutMove(m), this.useDepth);
      }
      this.dome.drawHud(view.projectionMatrix, mul4(view.transform.inverse.matrix, pose.transform.matrix));
    }

    // What the respondent does while the video plays.
    const dt = this.lastFrame ? Math.min(0.25, (time - this.lastFrame) / 1000) : 0;
    this.lastFrame = time;
    if (!a) return;
    if (this.phase === 'playing' && !this.video.paused) {
      this.rec.vrSec += dt;
      const i = Math.floor(this.video.currentTime);
      if (i >= 0 && i < this.rec.look.length) this.rec.look[i] = lookAngles(q, a.yaw);
      this.rec.offset = Math.max(this.rec.offset, Math.hypot(p.x - a.x, p.y - a.y, p.z - a.z));
      // Head travel from positions 0.1 s apart, so tracking jitter between frames doesn't add up.
      const last = this.lastPos;
      if (!last) this.lastPos = { x: p.x, y: p.y, z: p.z, t: time };
      else if (time - last.t >= TRAVEL_STEP_MS) {
        this.rec.travel += Math.hypot(p.x - last.x, p.y - last.y, p.z - last.z);
        this.lastPos = { x: p.x, y: p.y, z: p.z, t: time };
      }
      this.watch(p, q, a, time, now, dt);
    } else {
      this.lastPos = null;
      // Held for lying still: go on as soon as it moves.
      if (this.phase === 'held' && this.hold?.reason === 'still' && !this.stillness.feed(p, deg(facing(q)), deg(pitchOf(q)), now)) this.resume();
    }
  };
}
