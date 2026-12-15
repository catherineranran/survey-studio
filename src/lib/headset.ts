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

import type { HeadsetRecord, Lang, VideoAnswer, VideoSettings } from './types';

export type HeadsetState = 'waiting' | 'loading' | 'ready' | 'playing' | 'paused' | 'ended' | 'failed';
export const HEADSET_STATES: HeadsetState[] = ['waiting', 'loading', 'ready', 'playing', 'paused', 'ended', 'failed'];
/** What the headset may report (the survey sets 'waiting'). */
export const REPORTED_STATES: HeadsetState[] = ['loading', 'ready', 'playing', 'paused', 'ended', 'failed'];

export interface HeadsetDevice {
  ua: string;
  /** The browser can show VR. */
  xr: boolean;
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
  }
  if (typeof r.depth === 'boolean') vr.depth = r.depth;
  let sec = prev?.sec ?? 0;
  let look = prev?.look;
  if (typeof r.started === 'string' && r.started) {
    if (r.started !== vr.run) {
      // A new attempt: what was recorded so far becomes its base.
      vr.base = { sec, vrSec: vr.vrSec ?? 0, exits: vr.exits ?? 0, travel: vr.travel ?? 0 };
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
  }
  if (r.ended) vr.ended = r.ended;
  if (!sec && !ended && !prev?.err && !st?.joined) return prev;
  const out: VideoAnswer = { sec, end: ended, vr };
  if (look) out.look = look;
  if (prev?.err && !ended) out.err = prev.err;
  return out;
}
