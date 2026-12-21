import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLocalBackend } from './backend/local';
import { BackendError } from './backend/types';
import { buildColumns } from './export';
import { lintSurvey } from './lint';
import {
  CODE_ALPHABET,
  findHeadsetRun,
  headsetAnswer,
  headsetChecklist,
  isCode,
  newCode,
  newNumber,
  normalizeCode,
  normalizeWord,
  type HeadsetRunRow,
  type HeadsetStatus,
} from './headset';
import { createQuestion } from './questionTypes';
import { blankSurvey } from './templates';
import type { Survey, SurveyResponse, VideoSettings } from './types';
import { lookAngles } from './xr/headsetPlayer';
import { mul4, poseY, withoutMove } from './xr/dome';

class MemoryStorage {
  private items = new Map<string, string>();
  getItem(k: string) {
    return this.items.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.items.set(k, String(v));
  }
  removeItem(k: string) {
    this.items.delete(k);
  }
}

const g = globalThis as { window?: unknown };

beforeEach(() => {
  g.window = { localStorage: new MemoryStorage() };
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-14T10:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
  delete g.window;
});

const VIDEO: VideoSettings = { src: 'https://example.org/v/video.json#k=abc', view: 'wrap', span: 180, fov: 90, delivery: 'headset', depth: true };

function headsetSurvey(): { survey: Survey; qid: string } {
  const survey = blankSurvey('s1', 'VR');
  const q = createQuestion('video', survey);
  q.video = { ...VIDEO };
  survey.blocks[0].questions.push(q);
  return { survey, qid: q.id };
}

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return e instanceof BackendError ? e.code : 'other';
  }
};

describe('codes', () => {
  it('are five characters without look-alikes', () => {
    for (let i = 0; i < 50; i++) {
      const c = newCode();
      expect(isCode(c)).toBe(true);
      expect(c).not.toMatch(/[0O1IL2Z5S8B]/);
    }
    expect(newCode(() => 0)).toBe(CODE_ALPHABET[0].repeat(5));
    expect(newCode(() => 0.99999)).toBe(CODE_ALPHABET[CODE_ALPHABET.length - 1].repeat(5));
  });

  it('accept what people type', () => {
    expect(normalizeCode(' k7p-xq ')).toBe('K7PXQ');
    expect(isCode(normalizeCode('k8pxq'))).toBe(false); // 8 isn't used (it looks like B)
    expect(isCode(normalizeCode('k7pxq'))).toBe(true);
    expect(isCode('KMPXQ')).toBe(true);
    expect(isCode('KMPX')).toBe(false);
    expect(isCode('KMPX0')).toBe(false);
  });
});

describe('code words', () => {
  const now = 1_000_000_000;
  const run = (code: string, number: number, over: Partial<HeadsetRunRow> = {}): HeadsetRunRow => ({ code, number, word: 'test', state: 'waiting', pageSeenAt: now - 2000, ...over });
  const find = (rows: HeadsetRunRow[], typed: string, opts = {}) => findHeadsetRun(rows, typed, opts, now);
  const A = run('AAAAA', 27);
  const B = run('CCCCC', 64);

  it('are compared without capitals, spaces or signs', () => {
    expect(normalizeWord(' Te-st 1')).toBe('test1');
    expect(find([A], 'TEST ')).toEqual({ code: 'AAAAA' });
    expect(find([A], 'real')).toBeNull();
    expect(find([A], '')).toBeNull();
    // A pairing's own random code still works.
    expect(find([A, B], 'ccccc')).toEqual({ code: 'CCCCC' });
  });

  it('find the only run waiting; with several, the respondent picks the number on their screen', () => {
    expect(find([A], 'test')).toEqual({ code: 'AAAAA' });
    expect(find([B, A], 'test')).toEqual({ numbers: [27, 64] });
    expect(find([B, A], 'test', { number: 64 })).toEqual({ code: 'CCCCC' });
    expect(find([B, A], 'test', { number: 11 })).toEqual({ numbers: [27, 64] });
    // Runs that are through with the video, or whose page closed half an hour ago, don't count.
    expect(find([{ ...A, state: 'ended' }, B], 'test')).toEqual({ code: 'CCCCC' });
    expect(find([{ ...A, pageSeenAt: now - 31 * 60_000 }, B], 'test')).toEqual({ code: 'CCCCC' });
    expect(find([{ ...A, pageSeenAt: null }, B], 'test')).toEqual({ code: 'CCCCC' });
  });

  it('find the run the headset joined before without asking', () => {
    const real = { ...A, word: 'real' };
    const other = { ...B, word: 'real' };
    expect(find([real, other], 'real', { known: 'AAAAA' })).toEqual({ code: 'AAAAA' });
    // Unless its page isn't open just now: then it might be someone else's turn.
    expect(find([{ ...real, pageSeenAt: now - 60_000 }, other], 'real', { known: 'AAAAA' })).toEqual({ numbers: [27, 64] });
  });

  it('ask when the headset was in another run minutes ago (an old word typed again)', () => {
    const mine = { ...A, word: 'real' }; // my survey is at the scenario; someone else is at the test
    expect(find([mine, B], 'test', { known: 'AAAAA' })).toEqual({ numbers: [64] });
    // A lab headset passed on to the next participant joins theirs.
    expect(find([{ ...mine, state: 'ended', pageSeenAt: now - 11 * 60_000 }, B], 'test', { known: 'AAAAA' })).toEqual({ code: 'CCCCC' });
  });

  it('come with numbers no other run has', () => {
    const taken: number[] = [];
    for (let i = 0; i < 95; i++) taken.push(newNumber(taken)!);
    expect(new Set(taken).size).toBe(95);
    expect(taken.slice(0, 90).every((n) => n >= 10 && n <= 99)).toBe(true);
    expect(taken.slice(90).every((n) => n >= 100 && n <= 999)).toBe(true);
    expect(newNumber(Array.from({ length: 990 }, (_, i) => i + 10))).toBeNull();
  });
});

describe('the answer from the headset', () => {
  const status = (over: Partial<HeadsetStatus>): HeadsetStatus => ({
    seq: 1,
    question: 'q',
    state: 'waiting',
    report: {},
    joined: false,
    device: null,
    seen: null,
    ...over,
  });

  it('is empty until a headset connects', () => {
    expect(headsetAnswer('KMPXQ', status({}))).toBeUndefined();
    expect(headsetAnswer('KMPXQ', null)).toBeUndefined();
  });

  it('records the device, and the end with what the headset measured', () => {
    const joined = headsetAnswer('KMPXQ', status({ joined: true, device: { ua: 'OculusBrowser Quest 3', xr: true } }));
    expect(joined).toEqual({ sec: 0, end: false, vr: { code: 'KMPXQ', ua: 'OculusBrowser Quest 3', xr: true } });
    const ended = headsetAnswer(
      'KMPXQ',
      status({
        joined: true,
        state: 'ended',
        device: { ua: 'OculusBrowser Quest 3', xr: true },
        report: { sec: 95.04, look: [[1, 2], null], vrSec: 96, exits: 1, travel: 0.4, offset: 0.12, depth: true, started: 'a', ended: 'b' },
      }),
      joined,
    )!;
    expect(ended.end).toBe(true);
    expect(ended.sec).toBe(95);
    expect(ended.look).toEqual([[1, 2], null]);
    expect(ended.vr).toMatchObject({ code: 'KMPXQ', depth: true, vrSec: 96, exits: 1, travel: 0.4, offset: 0.12, started: 'a', ended: 'b' });
  });

  it('keeps the end and the seconds once reached', () => {
    const prev = { sec: 90, end: true, vr: { code: 'KMPXQ' } };
    const later = headsetAnswer('KMPXQ', status({ joined: true, state: 'paused', report: { sec: 10 } }), prev)!;
    expect(later.end).toBe(true);
    expect(later.sec).toBe(90);
  });

  it('adds up attempts when the headset page starts the video again', () => {
    const playing = (report: object) => status({ joined: true, state: 'playing', report });
    let a = headsetAnswer('KMPXQ', playing({ sec: 20, vrSec: 21, exits: 1, travel: 0.2, offset: 0.1, look: [[1, 1], [2, 2], null], started: 'run1' }))!;
    a = headsetAnswer('KMPXQ', playing({ sec: 40, vrSec: 41, exits: 1, travel: 0.3, offset: 0.1, look: [[1, 1], [2, 2], [3, 3]], started: 'run1' }), a)!;
    expect(a.vr).toMatchObject({ attempts: 1, started: 'run1', vrSec: 41, exits: 1, travel: 0.3 });
    // Reloaded: a fresh report, nothing started yet, changes nothing.
    a = headsetAnswer('KMPXQ', status({ joined: true, state: 'ready', report: {} }), a)!;
    expect(a.sec).toBe(40);
    // The second attempt.
    a = headsetAnswer('KMPXQ', playing({ sec: 5, vrSec: 6, exits: 0, travel: 0.1, offset: 0.3, look: [[9, 9], null, null], started: 'run2' }), a)!;
    expect(a.sec).toBe(45);
    expect(a.vr).toMatchObject({ attempts: 2, started: 'run1', vrSec: 47, exits: 1, travel: 0.4, offset: 0.3 });
    expect(a.look).toEqual([[9, 9], [2, 2], [3, 3]]);
  });

  it('records the experimenter’s checks: the first guided start, holds over attempts, the latest frame rate', () => {
    const dev = { ua: 'OculusBrowser Quest 3', xr: true, kind: 'headset' as const, model: 'Meta Quest 3', browser: 'Meta Quest Browser 41' };
    const guide = { seat: 'ok' as const, look: 'ok' as const, sound: 'nod' as const, height: 1.21, sec: 7.5 };
    const check = { xr: true, webgl2: true, maxTexture: 8192, battery: 0.64, charging: false };
    let a = headsetAnswer('KMPXQ', status({ joined: true, state: 'ready', device: dev, report: { step: 'done', guide, dur: 95, check } }))!;
    expect(a.vr).toMatchObject({ model: 'Meta Quest 3', browser: 'Meta Quest Browser 41', guide, dur: 95, battery: 0.64 });
    const playing = (report: object) => status({ joined: true, state: 'playing', device: dev, report });
    a = headsetAnswer('KMPXQ', playing({ sec: 30, started: 'run1', guide, held: 4, still: 0, outside: 2.5, cues: 0, stand: 0, height: 1.2, fps: 71.8, fpsRate: 72, fpsLow: 0.02, stallMs: 40 }), a)!;
    // Reloaded: the second attempt's shorter guided start doesn't replace the first.
    a = headsetAnswer(
      'KMPXQ',
      playing({ sec: 10, started: 'run2', guide: { ...guide, sound: null, sec: 2 }, held: 1, still: 12, outside: 6, cues: 1, stand: 3, height: 1.6, fps: 60, fpsRate: 72, fpsLow: 0.3, stallMs: 120 }),
      a,
    )!;
    expect(a.vr).toMatchObject({ guide, held: 5, still: 12, outside: 8.5, cues: 1, stand: 3, height: 1.6, fps: 60, fpsRate: 72, fpsLow: 0.3, stallMs: 120, attempts: 2 });
  });
});

describe('the survey page’s checklist', () => {
  const dev = { ua: 'OculusBrowser Quest 3', xr: true, model: 'Meta Quest 3', browser: 'Meta Quest Browser 41' };
  const st = (over: Partial<HeadsetStatus>): HeadsetStatus => ({ seq: 1, question: 'q', state: 'waiting', report: {}, joined: true, device: dev, seen: 0, ...over });
  const states = (s: HeadsetStatus | null, value?: { sec: number; end: boolean }) => headsetChecklist(s, value, 'en', 'ranranli.net/vr').map((c) => `${c.key}:${c.state}`);

  it('follows the headset from the code to the end', () => {
    expect(states(null)).toEqual(['connect:active', 'load:pending', 'setup:pending', 'watch:pending']);
    expect(states(st({ state: 'loading', report: { progress: 0.4 } }))).toEqual(['connect:done', 'load:active', 'setup:pending', 'watch:pending']);
    expect(states(st({ state: 'ready' }))).toEqual(['connect:done', 'load:done', 'setup:active', 'watch:pending']);
    expect(headsetChecklist(st({ state: 'ready', report: { step: 'seat' } }), undefined, 'en', '…')[2]).toEqual({ key: 'setup', state: 'active', text: 'In the headset: please sit down …' });
    expect(headsetChecklist(st({ state: 'ready', report: { step: 'sound' } }), undefined, 'en', '…')[2].text).toBe('In the headset: a short sound check …');
    expect(states(st({ state: 'playing', report: { t: 30, dur: 95, started: 'a' } }))).toEqual(['connect:done', 'load:done', 'setup:done', 'watch:active']);
    expect(states(st({ state: 'ended' }), { sec: 95, end: true })).toEqual(['connect:done', 'load:done', 'setup:done', 'watch:done']);
  });

  it('waits for the word of a video that has one, although the headset connected for an earlier video', () => {
    const at = (s: HeadsetStatus) => headsetChecklist(s, undefined, 'en', '…', 'real').map((c) => `${c.key}:${c.state}`);
    expect(at(st({ state: 'waiting' }))).toEqual(['connect:active', 'load:pending', 'setup:pending', 'watch:pending']);
    expect(at(st({ state: 'loading', report: { progress: 0 } }))).toEqual(['connect:done', 'load:active', 'setup:pending', 'watch:pending']);
  });

  it('names the headset, and says what to do when something is wrong', () => {
    expect(headsetChecklist(st({ state: 'ready' }), undefined, 'en', '…')[0].text).toBe('Headset connected: Meta Quest 3 · Meta Quest Browser 41');
    const noXr = headsetChecklist(st({ device: { ua: 'Chrome', xr: false } }), undefined, 'en', 'ranranli.net/vr');
    expect(noXr[0].state).toBe('error');
    expect(noXr[0].text).toContain('ranranli.net/vr');
    const still = headsetChecklist(st({ state: 'paused', report: { started: 'a', hold: 'still' } }), undefined, 'en', '…');
    expect(still[3]).toMatchObject({ state: 'warn', text: expect.stringContaining('lying still') });
    expect(headsetChecklist(st({ state: 'paused', report: { started: 'a', hold: 'hidden' } }), undefined, 'en', '…')[3].text).toContain('headset is off');
    // Back in VR after a pause: the step under way shows on the last line.
    expect(headsetChecklist(st({ state: 'ready', report: { started: 'a', step: 'look' } }), { sec: 40, end: false }, 'en', '…')[3]).toMatchObject({ state: 'active', text: 'In the headset: look straight ahead …' });
  });
});

describe('the survey checker', () => {
  it('wants each headset video on a page of its own', () => {
    const { survey } = headsetSurvey();
    const second = createQuestion('video', survey);
    second.video = { ...VIDEO };
    survey.blocks[0].questions.push(second);
    const warned = () => lintSurvey(survey).some((i) => /headset videos on one page/.test(i.message));
    expect(warned()).toBe(true);
    survey.blocks[0].questions.splice(survey.blocks[0].questions.length - 1, 0, createQuestion('page_break', survey));
    expect(warned()).toBe(false);
    survey.blocks[0].randomizeQuestions = true;
    expect(warned()).toBe(true);
    survey.blocks[0].pageMode = 'each';
    expect(warned()).toBe(false);
  });
});

describe('pairings in the browser (local backend)', () => {
  it('runs a respondent’s video from code to end', async () => {
    const backend = createLocalBackend();
    const { survey, qid } = headsetSurvey();
    await backend.createSurvey(survey);
    // Not published yet: respondents can't pair.
    expect(await codeOf(backend.headsetOpen('s1', false))).toBe('not_found');
    await backend.publish('s1', survey, 'open');

    const pairing = await backend.headsetOpen('s1', false);
    expect(isCode(pairing.code)).toBe(true);
    expect(await backend.headsetJoin('ZZZZZ', { ua: 'x', xr: true })).toBeNull();

    // The headset can connect before the survey reaches the video.
    let task = await backend.headsetJoin(pairing.code.toLowerCase(), { ua: 'Quest', xr: true });
    expect(task).toMatchObject({ seq: 0, video: null, state: 'waiting', lang: 'en', preview: false });

    const seq = await backend.headsetAssign(pairing, qid);
    expect(seq).toBe(1);
    // Putting the same video on again changes nothing.
    expect(await backend.headsetAssign(pairing, qid)).toBe(1);
    task = await backend.headsetJoin(pairing.code, { ua: 'Quest', xr: true });
    expect(task?.video?.src).toBe(VIDEO.src);

    expect(await backend.headsetReport(pairing.code, 1, 'playing', { t: 10, dur: 95, sec: 10 })).toBe(true);
    expect(await backend.headsetReport(pairing.code, 2, 'playing', {})).toBe(false); // not the current video
    let st = await backend.headsetStatus(pairing);
    expect(st).toMatchObject({ seq: 1, question: qid, state: 'playing', joined: true, device: { ua: 'Quest', xr: true }, seen: 0 });
    // The code typed on the computer as well: that browser doesn't replace the headset.
    await backend.headsetJoin(pairing.code, { ua: 'Desktop Chrome', xr: false });
    expect((await backend.headsetStatus(pairing))?.device).toEqual({ ua: 'Quest', xr: true });

    await backend.headsetReport(pairing.code, 1, 'ended', { sec: 95 });
    await backend.headsetReport(pairing.code, 1, 'paused', { sec: 95 }); // the end stays
    st = await backend.headsetStatus(pairing);
    expect(st?.state).toBe('ended');

    // Someone without the secret can't read or change it.
    expect(await backend.headsetStatus({ code: pairing.code, secret: 'nope' })).toBeNull();
    expect(await codeOf(backend.headsetAssign({ code: pairing.code, secret: 'nope' }, qid))).toBe('not_found');
  });

  it('code words lead each headset to its own respondent’s video, branch by branch', async () => {
    const backend = createLocalBackend();
    const survey = blankSurvey('s1', 'VR');
    const add = (code: string, src: string, headsetTest?: boolean) => {
      const q = createQuestion('video', survey);
      q.video = { ...VIDEO, src, code, headsetTest };
      survey.blocks[0].questions.push(q);
      return q.id;
    };
    const test = add('test', 'https://example.org/test/video.json#k=t', true);
    const captured = add('real', 'https://example.org/captured/video.json#k=c');
    const generated = add('session', 'https://example.org/generated/video.json#k=g');
    await backend.createSurvey(survey);
    await backend.publish('s1', survey, 'open');
    const quest = { ua: 'Quest', xr: true };
    const srcOf = async (code: string) => (await backend.headsetJoin(code, quest))?.video?.src;

    // Two people at the headset test at the same time.
    const p1 = await backend.headsetOpen('s1', false);
    const p2 = await backend.headsetOpen('s1', false);
    expect(p1.number).not.toBe(p2.number);
    expect(await backend.headsetFind('test')).toBeNull(); // neither is on the test page yet
    await backend.headsetAssign(p1, test);
    expect(await backend.headsetFind('test')).toEqual({ code: p1.code });
    await backend.headsetAssign(p2, test);
    expect(await backend.headsetFind('Test')).toEqual({ numbers: [p1.number!, p2.number!].sort((a, b) => a - b) });
    expect(await backend.headsetFind('test', { number: p2.number })).toEqual({ code: p2.code });
    await backend.headsetReport(p1.code, 1, 'ended', { sec: 10 });
    await backend.headsetReport(p2.code, 1, 'ended', { sec: 10 });

    // Later, the scenario: each branch has its word, and each headset finds its own run again.
    await backend.headsetAssign(p1, captured);
    await backend.headsetAssign(p2, generated);
    expect(await backend.headsetFind('real', { known: p1.code })).toEqual({ code: p1.code });
    expect(await backend.headsetFind('session', { known: p2.code })).toEqual({ code: p2.code });
    expect(await srcOf(p1.code)).toContain('/captured/');
    expect(await srcOf(p2.code)).toContain('/generated/');
  });

  it('a new preview takes over from the survey’s earlier ones', async () => {
    const backend = createLocalBackend();
    const { survey, qid } = headsetSurvey();
    await backend.createSurvey(survey);
    const v = { ...VIDEO, code: 'test' };
    const old = await backend.headsetOpen('s1', true);
    await backend.headsetAssign(old, qid, v);
    const fresh = await backend.headsetOpen('s1', true);
    await backend.headsetAssign(fresh, qid, v);
    expect(await backend.headsetFind('test', { known: old.code })).toEqual({ code: fresh.code });
    await backend.headsetStatus(old); // the earlier preview's page is still open after all
    expect(await backend.headsetFind('test')).toMatchObject({ numbers: expect.any(Array) });
  });

  it('takes respondents’ videos from the published survey only', async () => {
    const backend = createLocalBackend();
    const { survey, qid } = headsetSurvey();
    await backend.createSurvey(survey);
    await backend.publish('s1', survey, 'open');
    const pairing = await backend.headsetOpen('s1', false);
    await backend.headsetAssign(pairing, qid, { ...VIDEO, src: 'https://evil.example/video.json' });
    expect((await backend.headsetJoin(pairing.code, { ua: '', xr: true }))?.video?.src).toBe(VIDEO.src);
    expect(await codeOf(backend.headsetAssign(pairing, 'not-a-question'))).toBe('not_found');
  });

  it('previews use the page’s video, and a failed video can be put on again', async () => {
    const backend = createLocalBackend();
    const { survey, qid } = headsetSurvey();
    await backend.createSurvey(survey);
    const pairing = await backend.headsetOpen('s1', true);
    const draft = { ...VIDEO, src: 'https://example.org/draft/video.json#k=x' };
    expect(await backend.headsetAssign(pairing, qid, draft)).toBe(1);
    const task = await backend.headsetJoin(pairing.code, { ua: '', xr: true });
    expect(task).toMatchObject({ preview: true, video: { src: draft.src } });
    await backend.headsetReport(pairing.code, 1, 'failed', { err: 'no' });
    expect(await backend.headsetAssign(pairing, qid, draft)).toBe(2);
  });

  it('closed surveys don’t pair, and pairings expire after a day', async () => {
    const backend = createLocalBackend();
    const { survey } = headsetSurvey();
    await backend.createSurvey(survey);
    await backend.publish('s1', survey, 'closed');
    expect(await codeOf(backend.headsetOpen('s1', false))).toBe('closed');
    await backend.setStatus('s1', 'open');
    const pairing = await backend.headsetOpen('s1', false);
    vi.advanceTimersByTime(25 * 3600_000);
    expect(await backend.headsetJoin(pairing.code, { ua: '', xr: true })).toBeNull();
    expect(await backend.headsetStatus(pairing)).toBeNull();
  });
});

describe('headset geometry', () => {
  const deg = (x: number) => (x * Math.PI) / 180;
  const quatY = (a: number) => ({ x: 0, y: Math.sin(a / 2), z: 0, w: Math.cos(a / 2) });
  const quatX = (a: number) => ({ x: Math.sin(a / 2), y: 0, z: 0, w: Math.cos(a / 2) });

  it('reports where the head looks relative to the picture’s centre', () => {
    expect(lookAngles(quatY(0), 0)).toEqual([0, 0]);
    // A head turned 30° to the left (+Y) looks at yaw −30 (left is negative in the data).
    expect(lookAngles(quatY(deg(30)), 0)).toEqual([-30, 0]);
    // … unless the picture was centred there when VR started.
    expect(lookAngles(quatY(deg(30)), deg(30))).toEqual([0, 0]);
    expect(lookAngles(quatX(deg(20)), 0)).toEqual([0, 20]);
  });

  it('turns and moves the dome, and can drop the move for mono', () => {
    const m = poseY(deg(90), 1, 2, 3);
    // The picture's centre (−Z) turns to the left (−X).
    const v = [0, 0, -1, 0];
    const out = [0, 1, 2, 3].map((r) => m[r] * v[0] + m[4 + r] * v[1] + m[8 + r] * v[2] + m[12 + r] * v[3]);
    expect(out.map((x) => Math.round(x * 1000) / 1000 + 0)).toEqual([-1, 0, 0, 0]);
    expect(Array.from(withoutMove(m)).slice(12, 15)).toEqual([0, 0, 0]);
    expect(Array.from(mul4(poseY(0), m))).toEqual(Array.from(m));
  });
});

describe('export', () => {
  it('adds the headset’s columns to headset videos', () => {
    const { survey, qid } = headsetSurvey();
    const q = survey.blocks[0].questions.find((x) => x.id === qid)!;
    const r = {
      id: 'r1',
      surveyId: 's1',
      createdAt: '2026-12-14T10:00:00.000Z',
      answers: { [qid]: { sec: 95, end: true, look: [[0, 0]], vr: { code: 'KMPXQ', ua: 'Quest 3', xr: true, depth: true, vrSec: 96, exits: 0, travel: 0.3, offset: 0.1 } } },
      otherText: {},
      embedded: {},
      meta: {},
    } as unknown as SurveyResponse;
    const cols = buildColumns(survey, { values: 'codes', includePreview: false, includeTimings: false }).filter((c) => c.name.startsWith(q.variable));
    const row = Object.fromEntries(cols.map((c) => [c.name, c.get(r)]));
    expect(row).toMatchObject({
      [`${q.variable}_sec`]: 95,
      [`${q.variable}_end`]: 1,
      [`${q.variable}_look`]: '[[0,0]]',
      [`${q.variable}_vr_code`]: 'KMPXQ',
      [`${q.variable}_vr_device`]: 'Quest 3',
      [`${q.variable}_vr_capable`]: 1,
      [`${q.variable}_vr_depth`]: 1,
      [`${q.variable}_vr_time`]: 96,
      [`${q.variable}_vr_exits`]: 0,
      [`${q.variable}_vr_attempts`]: null,
    });
  });

  it('adds the experimenter’s checks and verdict', () => {
    const { survey, qid } = headsetSurvey();
    const q = survey.blocks[0].questions.find((x) => x.id === qid)!;
    const look = Array.from({ length: 95 }, (_, i) => (i < 40 ? [150, 0] : [5, 0]));
    const vr = {
      code: 'KMPXQ',
      model: 'Meta Quest 3',
      dur: 95,
      guide: { seat: 'ok', look: 'ok', sound: 'nod', height: 1.2, sec: 7.5 },
      fps: 71.9,
      fpsRate: 72,
      fpsLow: 0.01,
      stallMs: 35,
      held: 0,
      still: 0,
      outside: 40,
      cues: 2,
      height: 1.18,
      stand: 0,
      exits: 0,
    };
    const r = { id: 'r1', surveyId: 's1', createdAt: '2026-12-16T10:00:00.000Z', answers: { [qid]: { sec: 95, end: true, look, vr } }, otherText: {}, embedded: {}, meta: {} } as unknown as SurveyResponse;
    const cols = buildColumns(survey, { values: 'codes', includePreview: false, includeTimings: false }).filter((c) => c.name.startsWith(q.variable));
    const row = Object.fromEntries(cols.map((c) => [c.name, c.get(r)]));
    expect(row).toMatchObject({
      [`${q.variable}_vr_model`]: 'Meta Quest 3',
      [`${q.variable}_vr_seat`]: 'ok',
      [`${q.variable}_vr_facing`]: 'ok',
      [`${q.variable}_vr_sound`]: 'nod',
      [`${q.variable}_vr_guide_time`]: 7.5,
      [`${q.variable}_vr_height`]: 1.18,
      [`${q.variable}_vr_standing`]: 0,
      [`${q.variable}_vr_fps`]: 71.9,
      [`${q.variable}_vr_fps_rate`]: 72,
      [`${q.variable}_vr_stutter`]: 0.01,
      [`${q.variable}_vr_stall`]: 35,
      [`${q.variable}_vr_held`]: 0,
      [`${q.variable}_vr_still`]: 0,
      [`${q.variable}_vr_outside`]: 40,
      [`${q.variable}_vr_cues`]: 2,
      [`${q.variable}_vr_in_picture`]: 0.58,
      [`${q.variable}_vr_qc`]: 'check',
      [`${q.variable}_vr_flags`]: 'looked-away',
    });
  });
});
