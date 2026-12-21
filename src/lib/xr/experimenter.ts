// The virtual experimenter: what a lab assistant checks during a headset video, judged from
// what the headset senses. Small pure functions and state machines, so they can be tested
// without a headset. HeadsetPlayer feeds them while the respondent is in VR, the survey page
// shows the outcome as a checklist, and the export gives one row of checks per video.
//
// The checks are the same for every respondent and never block: a step that can't be
// confirmed goes on when its time is up and is recorded as such. Nothing here talks to the
// respondent in its own words; the page supplies all texts, and the voice lines are fixed
// recordings (public/xr/voice).

const round1 = (x: number) => Math.round(x * 10) / 10;
const round2 = (x: number) => Math.round(x * 100) / 100;

/** a − b in degrees, in (−180, 180]. */
export function angleDiff(a: number, b: number): number {
  let d = (a - b) % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
}

/* ------------------------------------------------------------------ the device */

export type DeviceKind = 'headset' | 'computer' | 'phone' | 'unknown';

export interface HeadsetIdentity {
  kind: DeviceKind;
  /** e.g. "Meta Quest 3"; null when the browser doesn't say. */
  model: string | null;
  /** e.g. "Meta Quest Browser 41". */
  browser: string | null;
}

function version(ua: string, re: RegExp): string | null {
  const m = ua.match(re);
  return m ? m[1].split('.')[0] : null;
}

function browserName(ua: string): string | null {
  const named: [RegExp, string][] = [
    [/OculusBrowser\/([\d.]+)/, 'Meta Quest Browser'],
    [/PicoBrowser\/([\d.]+)/, 'Pico Browser'],
    [/Wolvic\/([\d.]+)/, 'Wolvic'],
    [/VIVEBrowser\/([\d.]+)/i, 'VIVE Browser'],
    [/SamsungBrowser\/([\d.]+)/, 'Samsung Internet'],
    [/Edg\/([\d.]+)/, 'Edge'],
    [/Firefox\/([\d.]+)/, 'Firefox'],
    [/(?:Chrome|CriOS)\/([\d.]+)/, 'Chrome'],
    [/Version\/([\d.]+)[^)]*Safari/, 'Safari'],
  ];
  for (const [re, name] of named) {
    const v = version(ua, re);
    if (v) return `${name} ${v}`;
  }
  return null;
}

/**
 * Which device and browser opened the headset page, from the user agent; Apple Vision Pro,
 * whose Safari says "Macintosh", is told apart by touch input plus VR. Best effort: browsers
 * may say less than this, so the export keeps the full user agent too.
 */
export function identifyHeadset(ua: string, opts: { touchPoints?: number; xr?: boolean } = {}): HeadsetIdentity {
  const xr = !!opts.xr;
  const touch = (opts.touchPoints ?? 0) > 0;
  const browser = browserName(ua);
  const headset = (model: string | null): HeadsetIdentity => ({ kind: 'headset', model, browser });

  const quest = ua.match(/\bQuest(?: (3S|3|2|Pro))?\b/);
  if (/OculusBrowser\//.test(ua) || quest) return headset(quest?.[1] ? `Meta Quest ${quest[1]}` : 'Meta Quest');
  const pico = ua.match(/\bPico ?(4 Ultra|4|Neo ?3)/i);
  if (/PicoBrowser\//.test(ua) || pico) return headset(pico ? `Pico ${pico[1].replace(/neo ?3/i, 'Neo 3')}` : 'Pico');
  const vive = ua.match(/\bVIVE (Focus (?:3|Vision)|XR Elite|Flow)/i);
  if (/VIVEBrowser\//i.test(ua) || vive) return headset(vive ? `HTC VIVE ${vive[1]}` : 'HTC VIVE');
  if (/iPhone|iPod/.test(ua)) return { kind: 'phone', model: null, browser };
  if (/Macintosh/.test(ua) && touch) return xr ? headset('Apple Vision Pro') : { kind: 'phone', model: null, browser }; // iPads say Macintosh too
  if (/Android/.test(ua)) return xr ? headset('Android XR headset') : { kind: 'phone', model: null, browser };
  if (/Windows NT|Macintosh|X11|Linux|CrOS/.test(ua)) {
    if (!xr) return { kind: 'computer', model: null, browser };
    if (/Windows NT/.test(ua)) return headset('PC VR headset (Windows)');
    if (/Linux|X11/.test(ua)) return headset('Steam Frame or PC VR headset');
    return headset(null);
  }
  return { kind: xr ? 'headset' : 'unknown', model: null, browser };
}

/* ------------------------------------------------------------------ readiness */

export interface Readiness {
  /** The browser can show VR (WebXR immersive-vr). */
  xr: boolean;
  /** WebGL 2 works, and the largest texture it takes (pixels; 0 without WebGL 2). */
  webgl2: boolean;
  maxTexture: number;
  /** Battery 0..1 and whether it charges; null if the browser doesn't tell. */
  battery: number | null;
  charging: boolean | null;
}

export type ReadinessIssue = 'no-xr' | 'no-webgl2' | 'texture' | 'battery';

/** What stands in the way of watching a video of this size (pixels, depth rows included). */
export function readinessIssues(r: Readiness, size?: { width: number; height: number }): ReadinessIssue[] {
  const out: ReadinessIssue[] = [];
  if (!r.xr) out.push('no-xr');
  if (!r.webgl2) out.push('no-webgl2');
  else if (size && r.maxTexture > 0 && Math.max(size.width, size.height) > r.maxTexture) out.push('texture');
  if (r.battery !== null && r.battery < 0.15 && r.charging === false) out.push('battery');
  return out;
}

/** Asks the browser what readinessIssues needs (in the headset's browser, before VR). */
export async function probeReadiness(xr: boolean): Promise<Readiness> {
  let webgl2 = false;
  let maxTexture = 0;
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (gl) {
      webgl2 = true;
      maxTexture = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 0;
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
  } catch {
    /* no WebGL 2 */
  }
  let battery: number | null = null;
  let charging: boolean | null = null;
  try {
    const nav = navigator as unknown as { getBattery?: () => Promise<{ level: number; charging: boolean }> };
    const b = nav.getBattery ? await nav.getBattery() : null;
    if (b && Number.isFinite(b.level)) {
      battery = round2(b.level);
      charging = !!b.charging;
    }
  } catch {
    /* not told */
  }
  return { xr, webgl2, maxTexture, battery, charging };
}

/* ------------------------------------------------------------------ posture */

/** Eye height above the floor (m): seated up to SEATED_MAX, standing from STANDING_MIN. */
export const SEATED_MAX = 1.45;
export const STANDING_MIN = 1.55;

export type Posture = 'seated' | 'standing' | 'unsure';

export function posture(height: number): Posture {
  if (height >= 0.5 && height <= SEATED_MAX) return 'seated';
  if (height >= STANDING_MIN) return 'standing';
  return 'unsure';
}

/* ------------------------------------------------------------------ head gestures */

/**
 * Spots a nod: the head tips down at least `depth` degrees below where it rested and comes
 * back up within `within` ms. Feed it the head's pitch (degrees, > 0 up) every frame.
 */
export class NodDetector {
  private rest: number | null = null;
  private downAt: number | null = null;
  private lastT = 0;

  constructor(
    private depth = 10,
    private within = 1200,
  ) {}

  feed(pitch: number, t: number): boolean {
    const dt = this.lastT ? Math.min(250, Math.max(0, t - this.lastT)) : 0;
    this.lastT = t;
    if (this.rest === null) {
      this.rest = pitch;
      return false;
    }
    if (this.downAt === null) {
      if (pitch < this.rest - this.depth) {
        this.downAt = t;
        return false;
      }
      this.rest += (pitch - this.rest) * Math.min(1, dt / 1500); // follows slow changes of posture
      return false;
    }
    if (pitch > this.rest - this.depth * 0.4) {
      const nod = t - this.downAt <= this.within;
      this.downAt = null;
      return nod;
    }
    if (t - this.downAt > this.within * 1.5) {
      // Looking down, not nodding: that is where the head rests now.
      this.downAt = null;
      this.rest = pitch;
    }
    return false;
  }
}

/**
 * Whether the headset lies still, as on a table but never on a head (breathing and balance
 * move a worn headset by millimetres): over the last `windowMs` it moved less than `move`
 * metres along each axis and turned less than `turn` degrees. Once still, it counts as worn
 * again after a clear movement (5 mm or 1°).
 */
export class StillDetector {
  private samples: { t: number; x: number; y: number; z: number; yaw: number; pitch: number }[] = [];
  private at: { x: number; y: number; z: number; yaw: number; pitch: number } | null = null;

  constructor(
    /** How long it has to lie still to count (ms). */
    readonly windowMs = 10_000,
    private move = 0.0015,
    private turn = 0.15,
  ) {}

  get still(): boolean {
    return this.at !== null;
  }

  reset() {
    this.samples = [];
    this.at = null;
  }

  feed(p: { x: number; y: number; z: number }, yaw: number, pitch: number, t: number): boolean {
    if (this.at) {
      const s = this.at;
      if (Math.hypot(p.x - s.x, p.y - s.y, p.z - s.z) > 0.005 || Math.abs(angleDiff(yaw, s.yaw)) > 1 || Math.abs(pitch - s.pitch) > 1) this.reset();
      return this.still;
    }
    const last = this.samples[this.samples.length - 1];
    if (!last || t - last.t >= 100) this.samples.push({ t, x: p.x, y: p.y, z: p.z, yaw, pitch });
    while (this.samples.length && t - this.samples[0].t > this.windowMs) this.samples.shift();
    const first = this.samples[0];
    if (!first || t - first.t < this.windowMs * 0.95) return false;
    const lo = { x: Infinity, y: Infinity, z: Infinity, yaw: Infinity, pitch: Infinity };
    const hi = { x: -Infinity, y: -Infinity, z: -Infinity, yaw: -Infinity, pitch: -Infinity };
    for (const s of this.samples) {
      const v = { x: s.x, y: s.y, z: s.z, yaw: angleDiff(s.yaw, first.yaw), pitch: s.pitch };
      for (const k of ['x', 'y', 'z', 'yaw', 'pitch'] as const) {
        lo[k] = Math.min(lo[k], v[k]);
        hi[k] = Math.max(hi[k], v[k]);
      }
    }
    const still = hi.x - lo.x < this.move && hi.y - lo.y < this.move && hi.z - lo.z < this.move && hi.yaw - lo.yaw < this.turn && hi.pitch - lo.pitch < this.turn;
    if (still) this.at = { x: p.x, y: p.y, z: p.z, yaw, pitch };
    return still;
  }
}

/* ------------------------------------------------------------------ smoothness */

const RATES = [60, 72, 80, 90, 120];

/**
 * Frame times of the VR loop while the video plays: frames per second, the share of seconds
 * that fell clearly short of the headset's rate (stutter), and the longest gap between two
 * frames. Call `pause` when the video is held, so the gap doesn't count as a slow frame.
 */
export class FrameMeter {
  private last = 0;
  private from = 0;
  private count = 0;
  private perSec: number[] = [];
  private worst = 0;

  feed(t: number) {
    if (this.last) {
      const dt = t - this.last;
      if (dt > 0 && dt < 5000) this.worst = Math.max(this.worst, dt);
    }
    this.last = t;
    if (!this.from) {
      this.from = t;
      this.count = 0;
      return;
    }
    this.count++;
    if (t - this.from >= 1000) {
      this.perSec.push((this.count * 1000) / (t - this.from));
      this.from = t;
      this.count = 0;
    }
  }

  pause() {
    this.last = 0;
    this.from = 0;
    this.count = 0;
  }

  /** `rate`: the headset's display rate if the browser tells (XRSession.frameRate). */
  summary(rate?: number | null): { fps: number | null; rate: number | null; low: number | null; worstMs: number | null } {
    const n = this.perSec.length;
    if (!n) return { fps: null, rate: rate && rate > 0 ? rate : null, low: null, worstMs: null };
    const sorted = [...this.perSec].sort((a, b) => a - b);
    const median = sorted[Math.floor(n / 2)];
    // Without the browser's word, the rate is the common one nearest to the fastest seconds.
    const p90 = sorted[Math.min(n - 1, Math.floor(n * 0.9))];
    const nominal = rate && rate > 0 ? rate : RATES.reduce((best, r) => (Math.abs(r - p90) < Math.abs(best - p90) ? r : best), RATES[0]);
    const low = this.perSec.filter((f) => f < 0.85 * nominal).length / n;
    return { fps: round1(median), rate: nominal, low: round2(low), worstMs: Math.round(this.worst) };
  }
}

/* ------------------------------------------------------------------ the guided start */

export type GuideStep = 'seat' | 'look' | 'sound';
/** Fixed voice recordings (public/xr/voice/<lang>/<line>.m4a). */
export type VoiceLine = 'sit' | 'look' | 'nod' | 'start' | 'still' | 'end' | 'testEnd';
export const VOICE_LINES: VoiceLine[] = ['sit', 'look', 'nod', 'start', 'still', 'end', 'testEnd'];
/** Which text the panel in VR shows; the page supplies the words. */
export type GuidePanel = 'ready' | 'sit' | 'look' | 'listen' | 'noSound';

export interface GuideReading {
  /** Milliseconds, on any steadily rising clock. */
  t: number;
  /** Eye height above the floor (m); null when the headset doesn't know the floor. */
  height: number | null;
  /** Where the head faces (degrees, any zero) and its tilt (degrees, > 0 up). */
  yaw: number;
  pitch: number;
  /** A trigger press or pinch since the last reading. */
  select?: boolean;
  /** A voice line is still playing or waiting to. */
  speaking?: boolean;
}

export interface GuideResult {
  /** ok: seated (eye height ≤ 1.45 m for 1 s); timeout: not within 15 s; no-floor: check skipped. */
  seat: 'ok' | 'timeout' | 'no-floor' | null;
  /** ok: looked straight ahead and held still for 1.5 s; timeout: placed after 15 s anyway. */
  look: 'ok' | 'timeout' | null;
  /** nod: nodded when the voice asked (so they heard it); select: trigger or pinch instead. */
  sound: 'nod' | 'select' | 'timeout' | 'no-audio' | null;
  /** Eye height when the seat step ended (m). */
  height: number | null;
  /** Seconds the steps took. */
  sec: number;
}

export interface GuideView {
  step: GuideStep | 'done';
  panel: GuidePanel | null;
  /** How far a hold has got (0..1), for a bar under the panel's text. */
  progress: number | null;
  /** Voice lines to start now, in order. */
  say: VoiceLine[];
  /** True in the one reading where the look step ends: place the picture where the head faces now. */
  front: boolean;
}

export const GUIDE_TIMES = {
  seatHold: 1000,
  seatPrompt: 1200,
  seatRepeat: 8000,
  seatTimeout: 15000,
  lookHold: 1500,
  lookTimeout: 15000,
  /** Steady: the head turns slower than this (°/s) and is tilted less than levelPitch. */
  steadySpeed: 8,
  levelPitch: 25,
  soundRepeat: 9000,
  soundTimeout: 27000,
};

/**
 * The steps before a video starts, as a lab assistant would take them: sit down; look
 * straight ahead (the picture is then placed in that direction); and hear a voice that asks
 * for a nod. The panel never says "nod": only someone who hears the voice knows to.
 */
export class Guide {
  private i = 0;
  private stepAt: number | null = null;
  private firstAt: number | null = null;
  private holdFrom: number | null = null;
  private said = 0;
  private prev: GuideReading | null = null;
  private speed = 0;
  private nod = new NodDetector();
  private res: GuideResult = { seat: null, look: null, sound: null, height: null, sec: 0 };

  constructor(
    private steps: GuideStep[],
    /** Whether voice lines can play (asked when the sound step starts). */
    private audio: () => boolean,
  ) {}

  get step(): GuideStep | 'done' {
    return this.steps[this.i] ?? 'done';
  }

  get result(): GuideResult {
    return { ...this.res };
  }

  update(r: GuideReading): GuideView {
    const view: GuideView = { step: this.step, panel: null, progress: null, say: [], front: false };
    if (this.prev) {
      const dt = Math.max(1, r.t - this.prev.t);
      const speed = Math.hypot(angleDiff(r.yaw, this.prev.yaw), r.pitch - this.prev.pitch) / (dt / 1000);
      this.speed += (speed - this.speed) * Math.min(1, dt / 200);
    }
    this.prev = r;
    this.firstAt ??= r.t;
    // A step that ends hands over to the next within the same reading.
    for (let guard = 0; guard <= this.steps.length && this.step !== 'done'; guard++) {
      if (this.stepAt === null) {
        this.stepAt = r.t;
        this.holdFrom = null;
        this.said = 0;
        this.nod = new NodDetector();
      }
      if (!this.run(this.step, r, r.t - this.stepAt, view)) break;
      this.i++;
      this.stepAt = null;
    }
    view.step = this.step;
    if (view.step === 'done') {
      this.res.sec = round1((r.t - this.firstAt) / 1000);
      view.panel = null;
      view.progress = null;
    } else view.panel ??= 'ready';
    return view;
  }

  /** One reading of one step; true when the step is over. */
  private run(step: GuideStep, r: GuideReading, age: number, view: GuideView): boolean {
    const T = GUIDE_TIMES;
    switch (step) {
      case 'seat': {
        if (r.height === null) {
          this.res.seat = 'no-floor';
          return true;
        }
        if (posture(r.height) === 'seated') {
          this.holdFrom ??= r.t;
          if (r.t - this.holdFrom >= T.seatHold) {
            this.res.seat = 'ok';
            this.res.height = round2(r.height);
            return true;
          }
        } else this.holdFrom = null;
        if (age >= T.seatTimeout) {
          this.res.seat = 'timeout';
          this.res.height = round2(r.height);
          return true;
        }
        if (age >= T.seatPrompt) {
          view.panel = 'sit';
          if (this.said === 0 || (this.said === 1 && age >= T.seatRepeat)) {
            view.say.push('sit');
            this.said++;
          }
        }
        return false;
      }
      case 'look': {
        if (this.said === 0) {
          view.say.push('look');
          this.said++;
        }
        const steady = this.speed < T.steadySpeed && Math.abs(r.pitch) < T.levelPitch;
        if (steady) this.holdFrom ??= r.t;
        else this.holdFrom = null;
        const held = this.holdFrom === null ? 0 : r.t - this.holdFrom;
        if ((held >= T.lookHold && !r.speaking) || age >= T.lookTimeout) {
          this.res.look = held >= T.lookHold ? 'ok' : 'timeout';
          view.front = true;
          return true;
        }
        view.panel = 'look';
        view.progress = Math.min(1, held / T.lookHold);
        return false;
      }
      case 'sound': {
        if (!this.audio()) {
          this.res.sound = 'no-audio';
          return true;
        }
        if (r.select) {
          this.res.sound = 'select';
          return true;
        }
        if (this.nod.feed(r.pitch, r.t)) {
          this.res.sound = 'nod';
          return true;
        }
        if (age >= T.soundTimeout) {
          this.res.sound = 'timeout';
          return true;
        }
        if (this.said < Math.min(3, 1 + Math.floor(age / T.soundRepeat))) {
          view.say.push('nod');
          this.said++;
        }
        view.panel = age >= T.soundRepeat ? 'noSound' : 'listen';
        return false;
      }
    }
  }
}

/* ------------------------------------------------------------------ the verdict */

/** Share of the watched seconds in which the head pointed at the picture (up to `margin`° past its edge). */
export function inPictureShare(look: ([number, number] | null)[] | undefined, span: number, margin = 10): number | null {
  if (!look) return null;
  const seen = look.filter((l): l is [number, number] => Array.isArray(l));
  if (!seen.length) return null;
  const half = Math.min(180, (span || 180) / 2 + margin);
  return round2(seen.filter(([yaw]) => Math.abs(yaw) <= half).length / seen.length);
}

export interface QcInput {
  /** Video length and seconds played (s). */
  dur?: number | null;
  sec: number;
  end: boolean;
  look?: ([number, number] | null)[];
  span?: number;
  /** Share of seconds below 85 % of the headset's frame rate. */
  fpsLow?: number | null;
  /** Seconds held because the headset lay still; seconds standing; times VR was left. */
  still?: number | null;
  stand?: number | null;
  exits?: number | null;
  sound?: GuideResult['sound'];
}

export const QC_RULES = {
  /** Watched at least this share of the video (and to the end). */
  minWatched: 0.95,
  /** Looked at the picture in at least this share of the watched seconds. */
  minInPicture: 0.75,
  /** At most this share of seconds stuttered. */
  maxStutter: 0.1,
  /** Seconds held for a still headset that are tolerated, and seconds standing. */
  maxStill: 0,
  maxStanding: 10,
};

export type QcFlag = 'not-to-end' | 'looked-away' | 'stutter' | 'headset-still' | 'stood-up' | 'left-vr' | 'no-sound-check';
/** Flags that put the video's data in doubt; the others are information. */
export const QC_SERIOUS: QcFlag[] = ['not-to-end', 'looked-away', 'stutter', 'headset-still'];

export interface Qc {
  verdict: 'ok' | 'check';
  flags: QcFlag[];
  /** Share of the video watched (0..1), and share of watched seconds looking at the picture. */
  watched: number | null;
  inPicture: number | null;
}

export function qc(x: QcInput, rules = QC_RULES): Qc {
  const flags: QcFlag[] = [];
  const watched = x.dur && x.dur > 0 ? round2(Math.min(1, x.sec / x.dur)) : null;
  if (!x.end || (watched !== null && watched < rules.minWatched)) flags.push('not-to-end');
  const inPicture = inPictureShare(x.look, x.span ?? 180);
  if (inPicture !== null && inPicture < rules.minInPicture) flags.push('looked-away');
  if (typeof x.fpsLow === 'number' && x.fpsLow > rules.maxStutter) flags.push('stutter');
  if ((x.still ?? 0) > rules.maxStill) flags.push('headset-still');
  if ((x.stand ?? 0) > rules.maxStanding) flags.push('stood-up');
  if ((x.exits ?? 0) > 0) flags.push('left-vr');
  if (x.sound === 'timeout' || x.sound === 'no-audio') flags.push('no-sound-check');
  return { verdict: flags.some((f) => QC_SERIOUS.includes(f)) ? 'check' : 'ok', flags, watched, inPicture };
}
