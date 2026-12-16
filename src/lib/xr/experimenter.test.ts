import { describe, expect, it } from 'vitest';
import {
  FrameMeter,
  GUIDE_TIMES,
  Guide,
  NodDetector,
  StillDetector,
  angleDiff,
  identifyHeadset,
  inPictureShare,
  posture,
  qc,
  readinessIssues,
  type GuideReading,
  type GuideStep,
  type VoiceLine,
} from './experimenter';

const UA = {
  quest3: 'Mozilla/5.0 (X11; Linux x86_64; Quest 3) AppleWebKit/537.36 (KHTML, like Gecko) OculusBrowser/41.2.0.1.62 SamsungBrowser/4.0 Chrome/134.0.6998.135 VR Safari/537.36',
  quest3s: 'Mozilla/5.0 (X11; Linux x86_64; Quest 3S) AppleWebKit/537.36 (KHTML, like Gecko) OculusBrowser/41.0 SamsungBrowser/4.0 Chrome/134.0 VR Safari/537.36',
  quest2: 'Mozilla/5.0 (X11; Linux x86_64; Quest 2) AppleWebKit/537.36 (KHTML, like Gecko) OculusBrowser/33.1.0 SamsungBrowser/4.0 Chrome/126.0 VR Safari/537.36',
  questPro: 'Mozilla/5.0 (X11; Linux x86_64; Quest Pro) AppleWebKit/537.36 (KHTML, like Gecko) OculusBrowser/40.0 SamsungBrowser/4.0 Chrome/132.0 VR Safari/537.36',
  questBare: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) OculusBrowser/41.0 SamsungBrowser/4.0 Chrome/134.0 VR Safari/537.36',
  pico4: 'Mozilla/5.0 (Linux; Android 10; Pico 4 Build/QKQ1) AppleWebKit/537.36 (KHTML, like Gecko) PicoBrowser/3.4.10 Chrome/105.0 VR Safari/537.36',
  macSafari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15',
  winChrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  androidPhone: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36',
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  linuxChrome: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36',
};

describe('identifyHeadset', () => {
  it('names Meta Quest models and the browser', () => {
    expect(identifyHeadset(UA.quest3, { xr: true })).toEqual({ kind: 'headset', model: 'Meta Quest 3', browser: 'Meta Quest Browser 41' });
    expect(identifyHeadset(UA.quest3s).model).toBe('Meta Quest 3S');
    expect(identifyHeadset(UA.quest2).model).toBe('Meta Quest 2');
    expect(identifyHeadset(UA.questPro).model).toBe('Meta Quest Pro');
    expect(identifyHeadset(UA.questBare)).toMatchObject({ kind: 'headset', model: 'Meta Quest' });
  });

  it('recognises other headsets', () => {
    expect(identifyHeadset(UA.pico4, { xr: true })).toEqual({ kind: 'headset', model: 'Pico 4', browser: 'Pico Browser 3' });
    expect(identifyHeadset(UA.macSafari, { touchPoints: 5, xr: true })).toMatchObject({ kind: 'headset', model: 'Apple Vision Pro', browser: 'Safari 18' });
    expect(identifyHeadset(UA.winChrome, { xr: true })).toMatchObject({ kind: 'headset', model: 'PC VR headset (Windows)' });
    expect(identifyHeadset(UA.linuxChrome, { xr: true })).toMatchObject({ kind: 'headset', model: 'Steam Frame or PC VR headset', browser: 'Chrome 157' });
    expect(identifyHeadset(UA.androidPhone, { xr: true })).toMatchObject({ kind: 'headset', model: 'Android XR headset' });
  });

  it('tells computers and phones apart from headsets', () => {
    expect(identifyHeadset(UA.macSafari)).toEqual({ kind: 'computer', model: null, browser: 'Safari 18' });
    expect(identifyHeadset(UA.winChrome)).toEqual({ kind: 'computer', model: null, browser: 'Chrome 140' });
    expect(identifyHeadset(UA.androidPhone).kind).toBe('phone');
    expect(identifyHeadset(UA.iphone).kind).toBe('phone');
    expect(identifyHeadset(UA.macSafari, { touchPoints: 5 }).kind).toBe('phone'); // an iPad
  });
});

describe('readinessIssues', () => {
  const ok = { xr: true, webgl2: true, maxTexture: 8192, battery: 0.8, charging: false };
  it('passes a capable headset', () => {
    expect(readinessIssues(ok, { width: 2048, height: 3072 })).toEqual([]);
  });
  it('names what is missing', () => {
    expect(readinessIssues({ ...ok, xr: false })).toEqual(['no-xr']);
    expect(readinessIssues({ ...ok, webgl2: false, maxTexture: 0 })).toEqual(['no-webgl2']);
    expect(readinessIssues({ ...ok, maxTexture: 2048 }, { width: 2048, height: 3072 })).toEqual(['texture']);
    expect(readinessIssues({ ...ok, battery: 0.1 })).toEqual(['battery']);
    expect(readinessIssues({ ...ok, battery: 0.1, charging: true })).toEqual([]);
  });
});

describe('posture', () => {
  it('reads eye height above the floor', () => {
    expect(posture(1.2)).toBe('seated');
    expect(posture(1.45)).toBe('seated');
    expect(posture(1.5)).toBe('unsure');
    expect(posture(1.7)).toBe('standing');
    expect(posture(0.3)).toBe('unsure');
  });
});

describe('angleDiff', () => {
  it('wraps around', () => {
    expect(angleDiff(170, -170)).toBe(-20);
    expect(angleDiff(-170, 170)).toBe(20);
    expect(angleDiff(10, 350)).toBe(20);
  });
});

/** Feeds a pitch curve, sampled at 72 Hz, and returns the times (ms) at which a nod was seen. */
function nods(curve: (t: number) => number, ms: number) {
  const d = new NodDetector();
  const out: number[] = [];
  for (let t = 0; t <= ms; t += 1000 / 72) if (d.feed(curve(t), t)) out.push(Math.round(t));
  return out;
}

describe('NodDetector', () => {
  it('sees a nod', () => {
    // Rest at −3°, then down to −20° and back within 0.6 s, starting at 1 s.
    const nod = (t: number) => (t > 1000 && t < 1600 ? -3 - 17 * Math.sin(((t - 1000) / 600) * Math.PI) : -3);
    const seen = nods(nod, 3000);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toBeGreaterThan(1300);
    expect(seen[0]).toBeLessThan(1700);
  });
  it('ignores small dips and looking down for a while', () => {
    expect(nods((t) => (t > 1000 && t < 1500 ? -6 : 0), 3000)).toEqual([]);
    expect(nods((t) => (t > 1000 && t < 4000 ? -30 : 0), 5000)).toEqual([]);
  });
});

describe('StillDetector', () => {
  // A small deterministic wobble (no Math.random in tests).
  const wobble = (t: number, mm: number, deg: number) => ({
    p: { x: (mm / 1000) * Math.sin(t / 700), y: 1.2 + (mm / 1000) * Math.sin(t / 1100 + 1), z: (mm / 1000) * Math.cos(t / 900) },
    yaw: 5 + deg * Math.sin(t / 800),
    pitch: -2 + deg * Math.cos(t / 1300),
  });
  const run = (d: StillDetector, from: number, to: number, mm: number, deg: number) => {
    let firstStill: number | null = null;
    for (let t = from; t <= to; t += 1000 / 72) {
      const w = wobble(t, mm, deg);
      if (d.feed(w.p, w.yaw, w.pitch, t) && firstStill === null) firstStill = t;
    }
    return firstStill;
  };
  it('never calls a worn headset still', () => {
    expect(run(new StillDetector(), 0, 30_000, 3, 0.5)).toBeNull();
  });
  it('calls a headset on a table still after about 10 s, and worn again when it moves', () => {
    const d = new StillDetector();
    const at = run(d, 0, 15_000, 0.2, 0.02);
    expect(at).not.toBeNull();
    expect(at!).toBeGreaterThan(9000);
    expect(at!).toBeLessThan(10_500);
    expect(d.feed({ x: 0.02, y: 1.2, z: 0 }, 5, -2, 15_100)).toBe(false);
  });
});

describe('FrameMeter', () => {
  it('measures frame rate, stutter and the longest gap', () => {
    const m = new FrameMeter();
    let t = 0;
    for (let i = 0; i < 72 * 8; i++) m.feed((t += 1000 / 72)); // 8 s at 72 fps
    for (let i = 0; i < 36 * 2; i++) m.feed((t += 1000 / 36)); // 2 s at 36 fps
    const s = m.summary(72);
    expect(s.fps).toBeCloseTo(72, 0);
    expect(s.rate).toBe(72);
    // 1–2 of about 9 whole seconds (the slow stretch may straddle a second's boundary).
    expect(s.low!).toBeGreaterThanOrEqual(0.1);
    expect(s.low!).toBeLessThanOrEqual(0.25);
    expect(s.worstMs).toBe(28);
  });
  it('guesses the rate from the fastest seconds, and ignores held time', () => {
    const m = new FrameMeter();
    let t = 0;
    for (let i = 0; i < 90 * 5; i++) m.feed((t += 1000 / 90));
    m.pause();
    t += 20_000;
    for (let i = 0; i < 90 * 5; i++) m.feed((t += 1000 / 90));
    const s = m.summary();
    expect(s.rate).toBe(90);
    expect(s.low).toBe(0);
    expect(s.worstMs).toBeLessThan(20);
  });
});

/** Runs a guide at 72 readings a second; `head(t)` says where the head is. */
function walk(steps: GuideStep[], head: (t: number) => Partial<GuideReading>, opts: { audio?: boolean; ms?: number; voiceMs?: number } = {}) {
  const g = new Guide(steps, () => opts.audio ?? true);
  const said: { t: number; line: VoiceLine }[] = [];
  const panels = new Set<string>();
  let frontAt: number | null = null;
  let speakingUntil = 0;
  let doneAt: number | null = null;
  for (let t = 0; t <= (opts.ms ?? 60_000); t += 1000 / 72) {
    const v = g.update({ t, height: 1.2, yaw: 0, pitch: 0, speaking: t < speakingUntil, ...head(t) });
    for (const line of v.say) {
      said.push({ t: Math.round(t), line });
      speakingUntil = Math.max(speakingUntil, t) + (opts.voiceMs ?? 2500);
    }
    if (v.panel) panels.add(v.panel);
    if (v.front) frontAt = t;
    if (v.step === 'done') {
      doneAt = t;
      break;
    }
  }
  return { result: g.result, said, panels, frontAt, doneAt };
}

describe('Guide', () => {
  it('takes a seated, steady respondent who nods through all steps', () => {
    // Nods at 6 s: down 15° and back within half a second.
    const r = walk(['seat', 'look', 'sound'], (t) => ({ pitch: t > 6000 && t < 6500 ? -15 * Math.sin(((t - 6000) / 500) * Math.PI) : 0 }));
    expect(r.result).toMatchObject({ seat: 'ok', look: 'ok', sound: 'nod', height: 1.2 });
    expect(r.said.map((s) => s.line)).toEqual(['look', 'nod']); // seated already: no "sit"
    expect(r.frontAt).not.toBeNull();
    expect(r.frontAt!).toBeGreaterThanOrEqual(1000 + 2500); // waits for the voice to finish
    expect(r.doneAt!).toBeGreaterThan(6000);
    expect(r.panels.has('listen')).toBe(true);
    expect(r.result.sec).toBeGreaterThan(6);
  });

  it('asks a standing respondent to sit, twice, and goes on after 15 s', () => {
    const r = walk(['seat'], () => ({ height: 1.72 }));
    expect(r.result.seat).toBe('timeout');
    expect(r.result.height).toBe(1.72);
    expect(r.said.map((s) => s.line)).toEqual(['sit', 'sit']);
    expect(r.doneAt!).toBeCloseTo(GUIDE_TIMES.seatTimeout, -2);
  });

  it('passes when the respondent sits down after the prompt', () => {
    const r = walk(['seat'], (t) => ({ height: t < 4000 ? 1.7 : 1.15 }));
    expect(r.result.seat).toBe('ok');
    expect(r.doneAt!).toBeGreaterThan(5000);
    expect(r.doneAt!).toBeLessThan(5100);
  });

  it('skips the seat step without a floor, and the sound step without sound', () => {
    expect(walk(['seat'], () => ({ height: null })).result.seat).toBe('no-floor');
    expect(walk(['sound'], () => ({}), { audio: false }).result.sound).toBe('no-audio');
  });

  it('places the picture anyway when the head never holds still', () => {
    const r = walk(['look'], (t) => ({ yaw: 40 * Math.sin(t / 300) }));
    expect(r.result.look).toBe('timeout');
    expect(r.frontAt!).toBeCloseTo(GUIDE_TIMES.lookTimeout, -2);
  });

  it('repeats the sound question three times, shows the volume hint, then gives up', () => {
    const r = walk(['sound'], () => ({}));
    expect(r.result.sound).toBe('timeout');
    expect(r.said.map((s) => s.line)).toEqual(['nod', 'nod', 'nod']);
    expect(r.panels.has('noSound')).toBe(true);
  });

  it('takes a trigger press instead of a nod', () => {
    expect(walk(['sound'], (t) => ({ select: t > 3000 && t < 3020 })).result.sound).toBe('select');
  });
});

describe('qc', () => {
  const look = (n: number, outside: number) => Array.from({ length: n }, (_, i) => (i < outside ? ([150, 0] as [number, number]) : ([10, -5] as [number, number])));
  it('passes a complete, attentive, smooth viewing', () => {
    expect(qc({ dur: 95, sec: 95, end: true, look: look(95, 5), span: 180, fpsLow: 0.02, still: 0, stand: 0, exits: 0, sound: 'nod' })).toEqual({
      verdict: 'ok',
      flags: [],
      watched: 1,
      inPicture: 0.95,
    });
  });
  it('flags what puts the data in doubt', () => {
    const q = qc({ dur: 95, sec: 60, end: false, look: look(60, 30), span: 180, fpsLow: 0.3, still: 12, stand: 20, exits: 1, sound: 'timeout' });
    expect(q.verdict).toBe('check');
    expect(q.flags).toEqual(['not-to-end', 'looked-away', 'stutter', 'headset-still', 'stood-up', 'left-vr', 'no-sound-check']);
  });
  it('keeps information flags from failing a video', () => {
    expect(qc({ dur: 95, sec: 95, end: true, look: look(95, 0), exits: 1, stand: 30 }).verdict).toBe('ok');
  });
  it('measures the share of seconds in the picture', () => {
    expect(inPictureShare([[0, 0], [95, 0], [120, 0], null], 180)).toBe(0.67);
    expect(inPictureShare([], 180)).toBeNull();
  });
});
