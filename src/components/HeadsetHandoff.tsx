import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { getBackend, readConfig } from '../lib/backend';
import { headsetAddress, headsetAnswer, headsetChecklist, type HeadsetPairing, type HeadsetStatus } from '../lib/headset';
import { t } from '../lib/i18n';
import type { Lang, VideoAnswer, VideoSettings } from '../lib/types';
import { Button } from './ui';

// A video question watched on the respondent's own VR headset (delivery: 'headset'). The
// page shows the headset page's address and the code (the video's code word, or the
// respondent's own random code), follows what the headset reports and records it as the
// question's answer. See lib/headset.ts.

/** The respondent's run, from Respond: pairings belong to one run of one survey. */
export interface HeadsetRun {
  surveyId: string;
  /** Builder preview: the video comes from the page, and only the owner may open a pairing. */
  preview: boolean;
  /** Changes when a new run starts (the run's start time). */
  run: string;
}

export const HeadsetRunContext = createContext<HeadsetRun | null>(null);

const POLL_MS = 2000;
const HELP_AFTER_MS = 3 * 60_000;

const pairingKey = (surveyId: string) => `survey-studio.headset.${surveyId}`;

function readPairing(run: HeadsetRun): HeadsetPairing | null {
  try {
    const raw = window.localStorage.getItem(pairingKey(run.surveyId));
    const p = raw ? (JSON.parse(raw) as HeadsetPairing & { run: string; preview: boolean; at: number }) : null;
    if (p && p.run === run.run && p.preview === run.preview && Date.now() - p.at < 20 * 3600_000) return { code: p.code, secret: p.secret, number: p.number ?? null };
  } catch {
    /* none */
  }
  return null;
}

function keepPairing(run: HeadsetRun, p: HeadsetPairing) {
  try {
    window.localStorage.setItem(pairingKey(run.surveyId), JSON.stringify({ ...p, run: run.run, preview: run.preview, at: Date.now() }));
  } catch {
    /* only for reloads */
  }
}

// One pairing per run, shared by all headset videos of the survey (its random code is typed
// once; code words are typed for each video that has one).
const opening = new Map<string, Promise<HeadsetPairing>>();
function pairingFor(run: HeadsetRun): Promise<HeadsetPairing> {
  const kept = readPairing(run);
  if (kept) return Promise.resolve(kept);
  const key = `${run.surveyId}|${run.run}|${run.preview}`;
  let p = opening.get(key);
  if (!p) {
    p = getBackend()
      .then((b) => b.headsetOpen(run.surveyId, run.preview))
      .then((pairing) => {
        keepPairing(run, pairing);
        return pairing;
      });
    p.catch(() => opening.delete(key));
    opening.set(key, p);
  }
  return p;
}

export interface HeadsetHandoffProps {
  questionId: string;
  settings: VideoSettings;
  lang: Lang;
  value: VideoAnswer | undefined;
  onChange: (v: VideoAnswer | undefined) => void;
  labelledBy?: string;
}

export function HeadsetHandoff({ questionId, settings, lang, value, onChange, labelledBy }: HeadsetHandoffProps) {
  const run = useContext(HeadsetRunContext);
  const [pairing, setPairing] = useState<HeadsetPairing | null>(null);
  const [seq, setSeq] = useState<number | null>(null);
  const [status, setStatus] = useState<HeadsetStatus | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const [help, setHelp] = useState(false);
  const valueRef = useRef(value);
  valueRef.current = value;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const address = headsetAddress(readConfig().headsetAddress);
  const word = settings.code || undefined;
  const wordRef = useRef(word);
  wordRef.current = word;
  // A code word shows once the headset can find this run by it.
  const shown = word ? (seq !== null || value?.end || value?.err ? word : null) : (pairing?.code ?? null);

  // The pairing, and this video on it.
  useEffect(() => {
    if (!run) {
      setProblem('This video plays on a VR headset, which only works in the survey itself.');
      return;
    }
    let cancelled = false;
    let retry = 0;
    const attempt = async () => {
      try {
        const p = await pairingFor(run);
        if (cancelled) return;
        setPairing(p);
        // Watched (or skipped) already, e.g. back on this page: the headset stays on whatever
        // comes next, and this answer stays as it is.
        if (valueRef.current?.end || valueRef.current?.err) {
          setProblem(null);
          setOffline(false);
          return;
        }
        const backend = await getBackend();
        const n = await backend.headsetAssign(p, questionId, run.preview ? settingsRef.current : undefined);
        if (cancelled) return;
        setSeq(n);
        setProblem(null);
        setOffline(false);
      } catch (e) {
        if (cancelled) return;
        const code = (e as { code?: string }).code;
        if (code === 'network' || code === 'unknown' || code === undefined) {
          setOffline(true);
          retry = window.setTimeout(attempt, 4000);
        } else setProblem(e instanceof Error ? e.message : String(e));
      }
    };
    void attempt();
    return () => {
      cancelled = true;
      clearTimeout(retry);
    };
  }, [run, questionId]);

  // Follow the headset.
  useEffect(() => {
    if (!pairing || seq === null) return;
    let cancelled = false;
    let timer = 0;
    let asking = false; // one request at a time
    const poll = async () => {
      if (asking) return;
      asking = true;
      let done = false;
      try {
        const backend = await getBackend();
        const st = await backend.headsetStatus(pairing);
        if (!cancelled) {
          setOffline(false);
          if (st && st.seq === seq) {
            setStatus(st);
            const next = headsetAnswer(wordRef.current ?? pairing.code, st, valueRef.current);
            if (next && JSON.stringify(next) !== JSON.stringify(valueRef.current)) onChangeRef.current(next);
          }
          done = !!st && st.state === 'ended' && st.seq === seq; // nothing more to follow
        }
      } catch {
        if (!cancelled) setOffline(true);
      }
      asking = false;
      if (!cancelled && !done) timer = window.setTimeout(poll, document.hidden ? POLL_MS * 3 : POLL_MS);
    };
    void poll();
    const onVisible = () => {
      // Back to this tab: ask now (unless a request is on its way; it sets the next one).
      if (!document.hidden && !asking) {
        clearTimeout(timer);
        void poll();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [pairing, seq]);

  // After a while without the end (or when the headset fails), offer a way on.
  useEffect(() => {
    if (value?.end) return;
    const id = window.setTimeout(() => setHelp(true), HELP_AFTER_MS);
    return () => clearTimeout(id);
  }, [value?.end]);
  const failed = status?.state === 'failed';

  // The button to go on comes into view at the end.
  const rootRef = useRef<HTMLDivElement>(null);
  const wasEnded = useRef(!!value?.end);
  useEffect(() => {
    if (value?.end && !wasEnded.current) {
      wasEnded.current = true;
      rootRef.current?.closest('form')?.querySelector<HTMLElement>('[type="submit"]')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [value?.end]);

  const skip = () => {
    const state = status?.state ?? 'waiting';
    const base = valueRef.current ?? { sec: 0, end: false };
    onChange({ ...base, err: `Continued without the headset video (headset: ${status?.joined ? state : 'not connected'})`, vr: { ...base.vr, code: word ?? pairing?.code ?? '' } });
  };

  const r = status?.report ?? {};
  const checks = headsetChecklist(status, value, lang, address, word);
  const battery = r.check?.battery;
  const lowBattery = typeof battery === 'number' && battery < 0.15 && r.check?.charging === false && !value?.end;
  const pct = status?.state === 'playing' && r.dur ? Math.min(100, ((r.t ?? 0) / r.dur) * 100) : value?.end ? 100 : 0;

  return (
    <div ref={rootRef} className={`hs ${value?.end ? 'is-done' : ''}`} role="group" aria-labelledby={labelledBy} data-delivery="headset">
      <p className="hs-title">{t(lang, 'hsTitle')}</p>
      <ol className="hs-steps">
        <li>{t(lang, 'hsStep1')}</li>
        <li>
          {t(lang, 'hsStep2')}
          <strong className="hs-big">{address}</strong>
        </li>
        <li>
          {t(lang, 'hsStep3')}
          <strong className={`hs-big hs-code ${word ? '' : 'is-random'}`} aria-label={shown && !word ? shown.split('').join(' ') : undefined}>
            {shown ?? '·····'}
          </strong>
          {word && !!pairing?.number && !value?.end && (
            <span className="hs-number">
              {t(lang, 'hsNumber')} <strong>{pairing.number}</strong>
            </span>
          )}
        </li>
      </ol>
      {value?.err || problem ? (
        <div className="hs-status" role="status" aria-live="polite">
          <span className={`hs-dot is-${value?.err ? 'paused' : 'failed'}`} aria-hidden="true" />
          <span>{value?.err ? t(lang, 'hsSkipped') : problem}</span>
        </div>
      ) : (
        // The experimenter's checklist: what the headset has done, and what it waits for.
        <ul className="hs-checks" role="status" aria-live="polite">
          {checks.map((c) => (
            <li key={c.key} className={`hs-check is-${c.state}`}>
              <span className="hs-mark" aria-hidden="true" />
              <span>{c.text}</span>
            </li>
          ))}
        </ul>
      )}
      {offline && <p className="hs-warn">{t(lang, 'hsOffline')}</p>}
      {failed && !value?.end && !value?.err && <p className="hs-warn">{t(lang, 'hsFailed', { err: r.err ?? '?' })}</p>}
      {lowBattery && <p className="hs-warn">{t(lang, 'hsBattery', { pct: Math.round(battery! * 100) })}</p>}
      {(status?.state === 'playing' || value?.end) && (
        <span className="hs-track" aria-hidden="true">
          <span style={{ width: `${pct}%` }} />
        </span>
      )}
      {!value?.end && !value?.err && <p className="hs-note">{t(lang, 'hsKeepOpen')}</p>}
      {!value?.end && !value?.err && (help || failed || !!problem) && (
        <div className="hs-help">
          <p>
            <strong>{t(lang, 'hsHelp')}</strong> {t(lang, 'hsHelpText')}
          </p>
          <Button size="sm" variant="ghost" onClick={skip}>
            {t(lang, 'hsSkip')}
          </Button>
        </div>
      )}
    </div>
  );
}
