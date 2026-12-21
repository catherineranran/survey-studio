// Videos watched on the respondent's own VR headset (VideoSettings.delivery = 'headset').
//
// The survey page opens a pairing for the respondent (a short code) and puts each headset
// video on it in turn. The respondent opens the headset page (…/?vr, or a short address set
// in config.js) in the headset's browser and types the code once; the page then shows
// whatever video the survey has put on the pairing, plays it in VR and reports back. The
// survey page asks for the status every few seconds and lets the respondent continue when
// the headset reports the end. Supabase does this with the headset_* functions in
// schema.sql; the local backend keeps pairings in localStorage (headset page and survey in
// the same browser, for testing).
//
// A video can have a code word instead ("test"), the same for everyone, typed for that
// video. findHeadsetRun then tells whose run the headset belongs to: the one it joined
// before, or the only one waiting with that word; when several wait, the respondent picks
// the number their survey page shows.

import { t } from './i18n';
import type { HeadsetRecord, Lang, VideoAnswer, VideoSettings } from './types';
import type { DeviceKind, GuideResult, GuideStep, Readiness } from './xr/experimenter';

export type HeadsetState = 'waiting' | 'loading' | 'ready' | 'playing' | 'paused' | 'ended' | 'failed';
export const HEADSET_STATES: HeadsetState[] = ['waiting', 'loading', 'ready', 'playing', 'paused', 'ended', 'failed'];
/** What the headset may report (the survey sets 'waiting'). */
export const REPORTED_STATES: HeadsetState[] = ['loading', 'ready', 'playing', 'paused', 'ended', 'failed'];

export interface HeadsetDevice {
  ua: string;
  /** The browser can show VR. */
  xr: boolean;
  /** What the headset page made of the browser (experimenter.ts identifyHeadset; best effort). */
  kind?: DeviceKind;
  model?: string | null;
  browser?: string | null;
}

/** What the headset reports about the current video. */
export interface HeadsetReport {
  /** Loading: share downloaded, 0..1. */
  progress?: number;
  /** Where the video is, and how long it is (seconds). */
  t?: number;
  dur?: number;
  sec?: number;
  look?: ([number, number] | null)[];
  vrSec?: number;
  exits?: number;
  travel?: number;
  offset?: number;
  started?: string;
  ended?: string;
  depth?: boolean;
  err?: string;
  // The virtual experimenter (xr/experimenter.ts, xr/headsetPlayer.ts)
  /** The guided start's step under way in the headset; null or absent when none. */
  step?: GuideStep | 'done' | null;
  /** Why the video is held: headset off or showing its menu, or lying still. */
  hold?: 'hidden' | 'still' | null;
  /** How the guided start before the first play went. */
  guide?: GuideResult;
  fps?: number | null;
  fpsRate?: number | null;
  fpsLow?: number | null;
  stallMs?: number | null;
  held?: number;
  still?: number;
  outside?: number;
  cues?: number;
  height?: number | null;
  stand?: number | null;
  /** The headset page's check of the browser (VR, WebGL 2, battery). */
  check?: Readiness;
}

/** The survey page's view of a pairing. */
export interface HeadsetStatus {
  /** Which video the status is about (it goes up each time the survey puts on another). */
  seq: number;
  question: string | null;
  state: HeadsetState;
  report: HeadsetReport;
  /** A headset has opened the code. */
  joined: boolean;
  device: HeadsetDevice | null;
  /** Seconds since the headset last checked in; null if it never has. */
  seen: number | null;
}

/** The headset page's view of a pairing: the video to play now, if any. */
export interface HeadsetTask {
  seq: number;
  question: string | null;
  video: VideoSettings | null;
  state: HeadsetState;
  lang: Lang;
  /** Opened from the builder's preview. */
  preview: boolean;
}

export interface HeadsetPairing {
  code: string;
  secret: string;
  /** The survey page shows it next to a code word, to tell this run from others waiting with the same word. */
  number?: number | null;
}

/** What a typed code leads to: a pairing, or the numbers to pick one's own from. */
export type HeadsetFound = { code: string } | { numbers: number[] };

/** A run as findHeadsetRun sees it. */
export interface HeadsetRunRow {
  code: string;
  number: number | null;
  /** The code word of the video now on the pairing. */
  word: string | null;
  state: HeadsetState;
  /** When the survey page last asked how the video is going (ms); null if it never has or was started afresh. */
  pageSeenAt: number | null;
}

/** Codes avoid characters that look alike (0/O, 1/I/L, 2/Z, 5/S, 8/B). */
export const CODE_ALPHABET = 'ACDEFGHJKMNPQRTUVWXY34679';
export const CODE_LENGTH = 5;

export function newCode(random: () => number = Math.random): string {
  let c = '';
  for (let i = 0; i < CODE_LENGTH; i++) c += CODE_ALPHABET[Math.floor(random() * CODE_ALPHABET.length) % CODE_ALPHABET.length];
  return c;
}

/** What someone typed, as a code: capitals, without spaces or dashes. */
export function normalizeCode(text: string): string {
  return text.toUpperCase().replace(/[\s\-_.]/g, '');
}

export function isCode(text: string): boolean {
  return new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`).test(text);
}

export const WORD_MAX = 12;

/** A code word as it's stored and compared: small letters and digits. */
export function normalizeWord(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** A number no other run has: two digits, or three when those are all taken. */
export function newNumber(taken: Iterable<number | null | undefined>, random: () => number = Math.random): number | null {
  const used = new Set(taken);
  for (const [from, to] of [
    [10, 99],
    [100, 999],
  ]) {
    const free: number[] = [];
    for (let n = from; n <= to; n++) if (!used.has(n)) free.push(n);
    if (free.length) return free[Math.floor(random() * free.length) % free.length];
  }
  return null;
}

/** The survey page asks for the status every few seconds; within this time, it's open right now. */
const PAGE_OPEN_MS = 15_000;
/** Its respondent counts as waiting this much longer: the computer may sleep while they get the headset. */
const PAGE_WAITS_MS = 30 * 60_000;
const PAGE_RECENT_MS = 10 * 60_000;

/**
 * Whose run a code typed into a headset means (headset_find in schema.sql does the same).
 * A pairing's own code: that one. A code word, among the runs waiting with it:
 * - the one with the `number` the respondent picked;
 * - the run this headset joined before (`known`), if its survey page is open right now;
 * - the only one. But not if this headset was in another run minutes ago: then someone may
 *   have typed an old word, so it asks.
 * Otherwise the numbers to pick from; null when nobody waits with this word.
 */
export function findHeadsetRun(rows: HeadsetRunRow[], typed: string, opts: { known?: string | null; number?: number | null } = {}, now = Date.now()): HeadsetFound | null {
  const word = normalizeWord(typed);
  if (!word) return null;
  const own = rows.find((r) => r.code === word.toUpperCase());
  if (own) return { code: own.code };
  const seen = (r: HeadsetRunRow, within: number) => r.pageSeenAt !== null && now - r.pageSeenAt < within;
  const waiting = rows.filter((r) => r.word !== null && normalizeWord(r.word) === word && r.state !== 'ended' && seen(r, PAGE_WAITS_MS));
  const known = opts.known ? rows.find((r) => r.code === opts.known) : undefined;
  let hit: HeadsetRunRow | undefined;
  if (typeof opts.number === 'number') hit = waiting.find((r) => r.number === opts.number);
  else if (known && waiting.includes(known) && (waiting.length === 1 || seen(known, PAGE_OPEN_MS))) hit = known;
  else if (waiting.length === 1 && !(known && seen(known, PAGE_RECENT_MS))) hit = waiting[0];
  if (hit) return { code: hit.code };
  const numbers = waiting.map((r) => r.number).filter((n): n is number => n !== null);
  return numbers.length ? { numbers: numbers.sort((a, b) => a - b) } : null;
}

/** The address respondents type into the headset's browser, without https://. */
export function headsetAddress(configured?: string): string {
  const set = configured?.trim().replace(/^https?:\/\//i, '');
  if (set) return set;
  if (typeof window === 'undefined') return '?vr';
  const { host, pathname } = window.location;
  return `${host}${pathname}?vr`;
}

const round1 = (x: number) => Math.round(x * 10) / 10;
const round2 = (x: number) => Math.round(x * 100) / 100;
const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);

export type CheckState = 'done' | 'active' | 'pending' | 'warn' | 'error';
export interface HeadsetCheck {
  key: 'connect' | 'load' | 'setup' | 'watch';
  state: CheckState;
  text: string;
}

const clock = (sec: number | undefined) => {
  const s = Math.max(0, Math.floor(sec || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/**
 * The survey page's checklist while a headset video is on, as an experimenter would follow
 * it: headset connected, video loaded, set up in the headset (the guided start), watched to
 * the end. Each is done, under way, waiting, or needs the respondent ('warn', 'error').
 * `word`: the video's code word, if any. The headset may know the pairing from an earlier
 * video, so it counts as connected once it has started on this one.
 */
export function headsetChecklist(st: HeadsetStatus | null, value: VideoAnswer | undefined, lang: Lang, address: string, word?: string): HeadsetCheck[] {
  const r = st?.report ?? {};
  const state = st?.state;
  const ended = !!value?.end;
  const joined = !!st?.joined && !(word && state === 'waiting');
  const noXr = !ended && joined && !!st?.device && !st.device.xr && state !== 'playing';
  const via = [st?.device?.model, st?.device?.browser].filter(Boolean).join(' · ');
  const started = ended || (value?.sec ?? 0) > 0 || state === 'playing' || state === 'paused' || state === 'ended' || !!r.started;
  const loaded = started || state === 'ready';
  const stepText = (s: HeadsetReport['step']) =>
    s === 'seat' ? t(lang, 'hsCkSeat') : s === 'look' ? t(lang, 'hsCkLook') : s === 'sound' ? t(lang, 'hsCkSound') : t(lang, 'hsCkStarting');

  const connect: HeadsetCheck =
    !joined && !ended
      ? { key: 'connect', state: 'active', text: t(lang, 'hsWaiting') }
      : noXr
        ? { key: 'connect', state: 'error', text: t(lang, 'hsNoXr', { address }) }
        : { key: 'connect', state: 'done', text: via ? `${t(lang, 'hsCkConnected')}: ${via}` : t(lang, 'hsCkConnected') };

  let load: HeadsetCheck = { key: 'load', state: 'pending', text: t(lang, 'hsCkLoaded') };
  if (loaded) load = { ...load, state: 'done' };
  else if (state === 'loading' && !noXr) load = { ...load, state: 'active', text: t(lang, 'hsLoading', { pct: Math.floor((r.progress ?? 0) * 10) * 10 }) };
  else if (state === 'failed') load = { ...load, state: 'error' };

  let setup: HeadsetCheck = { key: 'setup', state: 'pending', text: t(lang, 'hsCkSettled') };
  if (started) setup = { ...setup, state: 'done' };
  else if (r.step) setup = { ...setup, state: 'active', text: stepText(r.step) };
  else if (state === 'ready' && !noXr) setup = { ...setup, state: 'active', text: t(lang, 'hsReady') };

  let watch: HeadsetCheck = { key: 'watch', state: 'pending', text: t(lang, 'hsCkWatched') };
  if (ended) watch = { ...watch, state: 'done' };
  else if (state === 'playing') watch = { ...watch, state: 'active', text: t(lang, 'hsPlaying', { now: clock(r.t), total: clock(r.dur) }) };
  else if (started && r.step) watch = { ...watch, state: 'active', text: stepText(r.step) }; // back in VR after a pause
  else if (started) watch = { ...watch, state: 'warn', text: r.hold === 'still' ? t(lang, 'hsHeldStill') : r.hold === 'hidden' ? t(lang, 'hsHeldOff') : t(lang, 'hsPaused') };

  return [connect, load, setup, watch];
}

/** Where they looked: the newest direction for each second, earlier attempts where it has none. */
function mergeLook(prev: VideoAnswer['look'], cur: unknown[]): NonNullable<VideoAnswer['look']> {
  const n = Math.max(prev?.length ?? 0, cur.length);
  return Array.from({ length: n }, (_, i) => {
    const c = cur[i];
    return Array.isArray(c) && c.length === 2 ? [num(c[0]), num(c[1])] : (prev?.[i] ?? null);
  });
}

/**
 * The video question's answer from a pairing's status: seconds played, the end, where they
 * looked, and what the headset adds. Undefined until something has happened.
 *
 * The headset's report covers the current attempt (each start of the video; reloading the
 * headset page starts it again). Attempts add up: seconds, time in VR, exits and head travel
 * are totals over attempts, like replays of a screen video.
 */
export function headsetAnswer(code: string, st: HeadsetStatus | null, prev?: VideoAnswer): VideoAnswer | undefined {
  const r = st?.report ?? {};
  const ended = st?.state === 'ended' || !!prev?.end;
  const vr: HeadsetRecord = { ...prev?.vr, code };
  if (st?.device) {
    vr.ua = st.device.ua.slice(0, 300);
    vr.xr = st.device.xr;
    if (st.device.model) vr.model = String(st.device.model).slice(0, 80);
    if (st.device.browser) vr.browser = String(st.device.browser).slice(0, 80);
  }
  if (typeof r.depth === 'boolean') vr.depth = r.depth;
  if (typeof r.dur === 'number' && r.dur > 0) vr.dur = r.dur;
  if (typeof r.check?.battery === 'number') vr.battery = r.check.battery;
  // The guided start before the first play counts (re-entering VR only repeats a step).
  if (r.guide && !vr.guide) vr.guide = { ...r.guide };
  let sec = prev?.sec ?? 0;
  let look = prev?.look;
  if (typeof r.started === 'string' && r.started) {
    if (r.started !== vr.run) {
      // A new attempt: what was recorded so far becomes its base.
      vr.base = {
        sec,
        vrSec: vr.vrSec ?? 0,
        exits: vr.exits ?? 0,
        travel: vr.travel ?? 0,
        held: vr.held ?? 0,
        still: vr.still ?? 0,
        outside: vr.outside ?? 0,
        cues: vr.cues ?? 0,
        stand: vr.stand ?? 0,
      };
      vr.run = r.started;
      vr.attempts = (vr.attempts ?? 0) + 1;
      vr.started ??= r.started;
    }
    const b = vr.base ?? { sec: 0, vrSec: 0, exits: 0, travel: 0 };
    sec = Math.max(sec, round1(b.sec + num(r.sec)));
    vr.vrSec = round1(b.vrSec + num(r.vrSec));
    vr.exits = b.exits + num(r.exits);
    vr.travel = round2(b.travel + num(r.travel));
    if (typeof r.offset === 'number') vr.offset = Math.max(vr.offset ?? 0, r.offset);
    if (Array.isArray(r.look)) look = mergeLook(prev?.look, r.look);
    // What the experimenter watched: holds, looking away and standing add up over attempts;
    // frame rate and eye height are the current attempt's.
    vr.held = round1((b.held ?? 0) + num(r.held));
    vr.still = round1((b.still ?? 0) + num(r.still));
    vr.outside = round1((b.outside ?? 0) + num(r.outside));
    vr.cues = (b.cues ?? 0) + num(r.cues);
    if (typeof r.stand === 'number') vr.stand = round1((b.stand ?? 0) + r.stand);
    if (typeof r.height === 'number') vr.height = r.height;
    if (typeof r.fps === 'number') {
      vr.fps = r.fps;
      if (typeof r.fpsRate === 'number') vr.fpsRate = r.fpsRate;
      if (typeof r.fpsLow === 'number') vr.fpsLow = r.fpsLow;
      if (typeof r.stallMs === 'number') vr.stallMs = r.stallMs;
    }
  }
  if (r.ended) vr.ended = r.ended;
  if (!sec && !ended && !prev?.err && !st?.joined) return prev;
  const out: VideoAnswer = { sec, end: ended, vr };
  if (look) out.look = look;
  if (prev?.err && !ended) out.err = prev.err;
  return out;
}
