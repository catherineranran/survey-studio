import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react';
import { Button } from '../components/ui';
import { getBackend } from '../lib/backend';
import { isCode, normalizeCode, type HeadsetReport, type HeadsetState, type HeadsetTask } from '../lib/headset';
import { t } from '../lib/i18n';
import type { Lang, VideoSettings } from '../lib/types';
import { openVideo, type VideoManifest } from '../lib/video';
import { Dome, mul4, perspective, poseY, rotX, translate, withoutMove, type DomePicture } from '../lib/xr/dome';
import { HeadsetPlayer, vrSupported, type HeadsetPhase } from '../lib/xr/headsetPlayer';

// The headset page (…/?vr): respondents open it in their VR headset's browser, type the
// code the survey shows, and watch the survey's headset videos here in VR. It reports to
// the survey (lib/headset.ts) how each video goes.
//
// For checking videos without a survey, a link can name the video directly:
//   …/?vr#v=<video link, URL-encoded>&span=180&depth=1   (&near=…&far=… to try other depth scales)
// Such links record nothing, and computers without VR get a preview on the screen.

const POLL_MS = 3000;
const REPORT_MS = 2000;
const CODE_KEY = 'survey-studio.vr.code';

function browserLang(): Lang {
  return typeof navigator !== 'undefined' && navigator.language?.toLowerCase().startsWith('de') ? 'de' : 'en';
}

const session = {
  get(k: string) {
    try {
      return window.sessionStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set(k: string, v: string | null) {
    try {
      if (v === null) window.sessionStorage.removeItem(k);
      else window.sessionStorage.setItem(k, v);
    } catch {
      /* only for reloads */
    }
  },
};

interface Direct {
  video: VideoSettings;
  near?: number;
  far?: number;
}

/** A video named in the link (…/?vr#v=…), for checking it without a survey. */
function directVideo(): Direct | null {
  const h = new URLSearchParams(window.location.hash.slice(1));
  const src = h.get('v');
  if (!src) return null;
  const num = (k: string) => {
    const n = Number(h.get(k));
    return h.has(k) && Number.isFinite(n) && n > 0 ? n : undefined;
  };
  return {
    video: { src, view: 'wrap', span: num('span') ?? 180, fov: 90, delivery: 'headset', depth: h.get('depth') !== '0' },
    near: num('near'),
    far: num('far'),
  };
}

type Load = { kind: 'none' } | { kind: 'loading'; progress: number } | { kind: 'ready' } | { kind: 'error'; message: string };

export function HeadsetPage() {
  const [direct] = useState(directVideo);
  const [lang, setLang] = useState<Lang>(browserLang);
  const [xr, setXr] = useState<boolean | null>(null);
  const [code, setCode] = useState<string | null>(() => {
    const q = normalizeCode(new URLSearchParams(window.location.search).get('vr') ?? '');
    if (isCode(q)) return q;
    const kept = session.get(CODE_KEY);
    return kept && isCode(kept) ? kept : null;
  });
  const [typed, setTyped] = useState('');
  const [badCode, setBadCode] = useState(false);
  const [joining, setJoining] = useState(false);
  const [task, setTask] = useState<HeadsetTask | null>(null);
  const [load, setLoad] = useState<Load>({ kind: 'none' });
  const [phase, setPhase] = useState<HeadsetPhase>('idle');
  const [offline, setOffline] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [preview, setPreview] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const playerRef = useRef<HeadsetPlayer | null>(null);
  const pictureRef = useRef<DomePicture | null>(null);
  const seqRef = useRef<number | null>(null);
  const lastReport = useRef(0);

  useEffect(() => {
    void vrSupported().then(setXr);
  }, []);

  /* --------------------------------------------------------- reporting */

  const report = useCallback(
    async (state: HeadsetState, extra: HeadsetReport = {}, now = true) => {
      const seq = seqRef.current;
      if (!code || seq === null || direct) return;
      const at = performance.now();
      if (!now && at - lastReport.current < REPORT_MS) return;
      lastReport.current = at;
      const p = playerRef.current;
      const v = videoRef.current;
      const r: HeadsetReport = { ...extra };
      if (v && Number.isFinite(v.duration)) {
        r.t = Math.round(v.currentTime * 10) / 10;
        r.dur = Math.round(v.duration * 10) / 10;
      }
      if (p) Object.assign(r, p.log);
      try {
        const backend = await getBackend();
        const current = await backend.headsetReport(code, seq, state, r);
        setOffline(false);
        // The survey has moved on to another video (or the code has expired): leave VR, so
        // the page asks again what to play.
        if (!current && seqRef.current === seq) playerRef.current?.leave();
      } catch {
        setOffline(true);
      }
    },
    [code, direct],
  );

  /* --------------------------------------------------------- pairing */

  const join = useCallback(
    async (c: string) => {
      const backend = await getBackend();
      return backend.headsetJoin(c, { ua: navigator.userAgent, xr: !!(await vrSupported()) });
    },
    [],
  );

  const connect = async () => {
    const c = normalizeCode(typed);
    if (!isCode(c)) {
      setBadCode(true);
      return;
    }
    setJoining(true);
    try {
      const got = await join(c);
      if (!got) setBadCode(true);
      else {
        setBadCode(false);
        session.set(CODE_KEY, c);
        setCode(c);
        setLang(got.lang);
        setTask(got);
      }
    } catch {
      setOffline(true);
    } finally {
      setJoining(false);
    }
  };

  // While no video plays, ask every few seconds what to play.
  const busy = phase === 'starting' || phase === 'countdown' || phase === 'playing' || phase === 'held' || phase === 'tap' || phase === 'outro';
  useEffect(() => {
    if (!code || direct || busy) return;
    let cancelled = false;
    let timer = 0;
    const poll = async () => {
      try {
        const got = await join(code);
        if (cancelled) return;
        setOffline(false);
        if (!got) {
          // The pairing has expired.
          session.set(CODE_KEY, null);
          setCode(null);
          setTask(null);
          return;
        }
        setLang(got.lang);
        setTask((old) => (old && old.seq === got.seq && old.video && got.video && JSON.stringify(old.video) === JSON.stringify(got.video) ? old : got));
      } catch {
        if (!cancelled) setOffline(true);
      }
      if (!cancelled) timer = window.setTimeout(poll, POLL_MS);
    };
    void poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [code, direct, busy, join]);

  /* --------------------------------------------------------- the video */

  const video: VideoSettings | null = direct ? direct.video : (task?.video ?? null);
  const seq = direct ? 0 : (task?.seq ?? null);
  const finishedBefore = !direct && task?.state === 'ended';

  useEffect(() => {
    playerRef.current?.dispose();
    playerRef.current = null;
    seqRef.current = seq;
    setPhase('idle');
    setPreview(false);
    if (!video || finishedBefore) {
      setLoad({ kind: 'none' });
      return;
    }
    let cancelled = false;
    let release = () => {};
    const el = document.createElement('video');
    el.playsInline = true;
    el.preload = 'auto';
    videoRef.current = el;
    setLoad({ kind: 'loading', progress: 0 });
    let lastPct = -1;
    void report('loading', { progress: 0 });
    openVideo(video.src, (f) => {
      if (cancelled) return;
      setLoad({ kind: 'loading', progress: f });
      const pct = Math.floor(f * 10);
      if (pct !== lastPct) {
        lastPct = pct;
        void report('loading', { progress: f }, false);
      }
    })
      .then(async (opened) => {
        if (cancelled) return opened.release();
        release = opened.release;
        // WebGL may only draw videos from this site or from hosts that allow it (CORS);
        // decrypted folders are local (blob:) anyway.
        if (!opened.url.startsWith('blob:')) el.crossOrigin = 'anonymous';
        el.src = opened.url;
        await new Promise<void>((resolve, reject) => {
          el.addEventListener('loadedmetadata', () => resolve(), { once: true });
          el.addEventListener('error', () => reject(new Error('The browser couldn’t play the video file.')), { once: true });
          el.load();
        });
        if (cancelled) return;
        if (!el.videoWidth || !el.videoHeight) throw new Error('The browser played the sound but not the picture (unsupported video format).');
        const m: VideoManifest | undefined = opened.manifest;
        const depth = m?.depth ? { ...m.depth, near: direct?.near ?? m.depth.near, far: direct?.far ?? m.depth.far } : null;
        pictureRef.current = { span: video.span || 180, width: el.videoWidth, height: el.videoHeight, depth };
        setLoad({ kind: 'ready' });
        void report('ready');
      })
      .catch((e) => {
        if (cancelled) return;
        const message = e instanceof Error ? e.message : String(e);
        setLoad({ kind: 'error', message });
        void report('failed', { err: message });
      });
    return () => {
      cancelled = true;
      playerRef.current?.dispose();
      playerRef.current = null;
      el.removeAttribute('src');
      el.load();
      release();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [video?.src, video?.span, video?.depth, seq, finishedBefore, attempt]);

  // While it plays, tell the survey where it is.
  useEffect(() => {
    if (phase !== 'playing') return;
    const id = window.setInterval(() => void report('playing', {}, false), REPORT_MS);
    return () => clearInterval(id);
  }, [phase, report]);

  const onPhase = useCallback(
    (p: HeadsetPhase) => {
      setPhase(p);
      if (p === 'playing') void report('playing');
      else if (p === 'paused' || p === 'held') void report('paused');
      else if (p === 'outro' || p === 'done') void report('ended');
    },
    [report],
  );

  const enter = () => {
    const el = videoRef.current;
    const pic = pictureRef.current;
    if (!el || !pic || !video) return;
    try {
      if (!playerRef.current)
        playerRef.current = new HeadsetPlayer(
          el,
          pic,
          video.depth !== false,
          {
            startsIn: (n) => t(lang, 'vrStartsIn', { n }),
            startsHint: t(lang, 'vrStartsHint'),
            tap: t(lang, 'vrTap'),
            ended: [t(lang, 'vrEndedTitle'), t(lang, 'vrEndedHint')],
          },
          onPhase,
          (message) => {
            setLoad({ kind: 'error', message });
            void report('failed', { err: message });
          },
        );
      playerRef.current.enter().catch((e) => {
        setLoad({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
      });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setLoad({ kind: 'error', message });
      void report('failed', { err: message });
    }
  };

  const forget = () => {
    session.set(CODE_KEY, null);
    setCode(null);
    setTask(null);
    setTyped('');
  };

  /* --------------------------------------------------------- page */

  const done = phase === 'done' || phase === 'outro' || finishedBefore;
  const showPreview = xr === false && (!!direct || !!task?.preview) && load.kind === 'ready';
  return (
    <div className="vrp" lang={lang}>
      <main className="vrp-main">
        <h1 className="vrp-title">{t(lang, 'vrTitle')}</h1>

        {xr === false && <p className="vrp-warn">{t(lang, 'vrNoXr')}</p>}

        {!direct && !code && (
          <form
            className="vrp-card"
            onSubmit={(e) => {
              e.preventDefault();
              void connect();
            }}
          >
            <label className="vrp-label" htmlFor="vrp-code">
              {t(lang, 'vrIntro')}
            </label>
            <div className="vrp-row">
              <input
                id="vrp-code"
                className="vrp-code"
                value={typed}
                maxLength={8}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                aria-label={t(lang, 'vrCode')}
                aria-invalid={badCode || undefined}
                onChange={(e) => {
                  setTyped(normalizeCode(e.target.value));
                  setBadCode(false);
                }}
              />
              <Button variant="primary" type="submit" disabled={joining || !typed}>
                {t(lang, 'vrConnect')}
              </Button>
            </div>
            {badCode && <p className="vrp-error">{t(lang, 'vrBadCode')}</p>}
          </form>
        )}

        {(direct || code) && (
          <section className="vrp-card" aria-live="polite">
            {code && !direct && <p className="vrp-small">{t(lang, 'vrConnected', { code })}</p>}
            {offline && <p className="vrp-warn">{t(lang, 'hsOffline')}</p>}
            {done ? (
              <>
                <p className="vrp-big">{t(lang, 'vrDone')}</p>
                <p>{t(lang, 'vrDoneHint')}</p>
              </>
            ) : load.kind === 'none' ? (
              <p>{t(lang, 'vrWaiting')}</p>
            ) : load.kind === 'loading' ? (
              <>
                <p>{t(lang, 'vrLoading', { pct: Math.floor(load.progress * 10) * 10 })}</p>
                <span className="vrp-track" aria-hidden="true">
                  <span style={{ width: `${Math.round(load.progress * 100)}%` }} />
                </span>
              </>
            ) : load.kind === 'error' ? (
              <>
                <p className="vrp-error">{t(lang, 'vrError', { err: load.message })}</p>
                <Button onClick={() => setAttempt((n) => n + 1)}>{t(lang, 'vrRetry')}</Button>
              </>
            ) : phase === 'playing' || phase === 'countdown' || phase === 'held' || phase === 'tap' || phase === 'starting' ? (
              <p>{t(lang, 'vrPlaying')}</p>
            ) : (
              <>
                <p className="vrp-big">{t(lang, phase === 'paused' ? 'vrPaused' : 'vrReady')}</p>
                {xr !== false && (
                  <>
                    <p>{t(lang, phase === 'paused' ? 'vrPausedHint' : 'vrReadyHint')}</p>
                    <Button variant="primary" className="vrp-enter" disabled={!xr} onClick={enter}>
                      {t(lang, 'vrEnter')}
                    </Button>
                  </>
                )}
                {showPreview && !preview && (
                  <Button variant={xr === false ? 'primary' : 'ghost'} onClick={() => setPreview(true)}>
                    {t(lang, 'vrPreview')}
                  </Button>
                )}
              </>
            )}
            {code && !direct && !busy && (
              <button type="button" className="link-btn vrp-small" onClick={forget}>
                {t(lang, 'vrOtherCode')}
              </button>
            )}
          </section>
        )}

        {preview && videoRef.current && pictureRef.current && (
          <ScreenPreview video={videoRef.current} picture={pictureRef.current} depth={video?.depth !== false} lang={lang} />
        )}
      </main>
    </div>
  );
}

const PREVIEW_FOV = (75 * Math.PI) / 180; // vertical

/**
 * The headset picture on a computer screen, for checking a video: drag to look around;
 * "Parallax" sways the eye from side to side to show the depth.
 */
function ScreenPreview({ video, picture, depth, lang }: { video: HTMLVideoElement; picture: DomePicture; depth: boolean; lang: Lang }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const look = useRef({ yaw: 0, pitch: 0 });
  const [sway, setSway] = useState(true);
  const [playing, setPlaying] = useState(false);
  const swayRef = useRef(sway);
  swayRef.current = sway;

  useEffect(() => {
    const canvas = canvasRef.current!;
    const gl = canvas.getContext('webgl2', { antialias: true });
    if (!gl) return;
    const dome = new Dome(gl);
    dome.setPicture(picture);
    const useDepth = depth && dome.hasDepth;
    let raf = 0;
    const frame = (time: number) => {
      raf = requestAnimationFrame(frame);
      const w = Math.round(canvas.clientWidth * Math.min(2, window.devicePixelRatio || 1));
      const h = Math.round(canvas.clientHeight * Math.min(2, window.devicePixelRatio || 1));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      if (video.readyState >= 2) dome.upload(video);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, w, h);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      const { yaw, pitch } = look.current;
      // The eye: turned by yaw / pitch and, with parallax on, swaying 6 cm to each side.
      const dx = swayRef.current && useDepth ? 0.06 * Math.sin(time / 600) : 0;
      const eye = mul4(rotX(-pitch), mul4(poseY(-yaw), translate(-dx, 0, 0)));
      dome.draw(perspective(PREVIEW_FOV, w / Math.max(1, h)), useDepth ? eye : withoutMove(eye), useDepth);
    };
    raf = requestAnimationFrame(frame);
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    video.addEventListener('play', onPlay);
    video.addEventListener('pause', onPause);
    return () => {
      cancelAnimationFrame(raf);
      video.removeEventListener('play', onPlay);
      video.removeEventListener('pause', onPause);
      video.pause();
    };
  }, [video, picture, depth]);

  // As in the survey's video player, the picture follows the pointer; the middle of the
  // view stays on the picture.
  const drag = useRef<{ x: number; y: number } | null>(null);
  const onDown = (e: PointerEvent) => {
    drag.current = { x: e.clientX, y: e.clientY };
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onMove = (e: PointerEvent) => {
    if (!drag.current) return;
    const k = PREVIEW_FOV / Math.max(1, (e.target as HTMLElement).clientHeight);
    const half = (picture.span * Math.PI) / 360;
    look.current.yaw = Math.max(-half, Math.min(half, look.current.yaw + (e.clientX - drag.current.x) * k));
    look.current.pitch = Math.max(-1.4, Math.min(1.4, look.current.pitch + (e.clientY - drag.current.y) * k));
    drag.current = { x: e.clientX, y: e.clientY };
  };
  return (
    <section className="vrp-preview">
      <p className="vrp-small">{t(lang, 'vrPreviewHint')}</p>
      <canvas ref={canvasRef} className="vrp-canvas" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={() => (drag.current = null)} />
      <div className="vrp-row">
        <Button onClick={() => (video.paused ? void video.play() : video.pause())}>{playing ? 'Pause' : 'Play'}</Button>
        <label className="vrp-small">
          <input type="checkbox" checked={sway} onChange={(e) => setSway(e.target.checked)} /> Parallax
        </label>
      </div>
    </section>
  );
}
