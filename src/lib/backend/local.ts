// Browser-only storage. Surveys and responses live in this browser's localStorage,
// so a survey link only works on this device. Good for building, testing and
// in-person data collection on one tablet; use Supabase to collect from anyone.

import { uuid } from '../ids';
import { normalizeSurvey } from '../templates';
import type { Lang, PublicSurvey, ResponseData, Survey, SurveyRecord, SurveyResponse, SurveyStatus, SurveySummary, VideoSettings } from '../types';
import { COMPLETION_CODE_RE, completionUrl, type CompletionCodes } from '../prolific';
import { REPORTED_STATES, findHeadsetRun, newCode, newNumber, normalizeCode, type HeadsetDevice, type HeadsetReport, type HeadsetState } from '../headset';
import { setLocalVideoReader } from '../video';
import { videoLinks } from '../videoUpload';
import { createLocalVideoStore, readLocalVideo } from './localVideos';
import { BackendError, CONFLICT_MESSAGE, SHARING_NEEDS_DATABASE, binCutoff, type Backend, type VideoStore } from './types';

const SURVEYS_KEY = 'survey-studio.surveys.v1';
const responsesKey = (id: string) => `survey-studio.responses.v1.${id}`;
const codesKey = (id: string) => `survey-studio.completion.v1.${id}`;
// Headset pairings: the headset page has to be open in this same browser (another tab).
const HEADSETS_KEY = 'survey-studio.headsets.v1';
// When each pairing's survey page last asked for its status. Kept apart: the survey page
// writes these while the headset page writes its reports.
const HEADSET_PAGES_KEY = 'survey-studio.headset-pages.v1';
const HEADSET_DAY = 86_400_000;

interface LocalHeadset {
  code: string;
  secret: string;
  number?: number | null;
  surveyId: string;
  preview: boolean;
  lang: Lang;
  seq: number;
  question: string | null;
  video: VideoSettings | null;
  state: HeadsetState;
  report: HeadsetReport;
  device: HeadsetDevice | null;
  joinedAt: number | null;
  seenAt: number | null;
  createdAt: number;
}

// Some embedded browsers block storage; fall back to memory so the app still works.
const memory = new Map<string, string>();
const store = {
  get(key: string): string | null {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return memory.get(key) ?? null;
    }
  },
  set(key: string, value: string) {
    try {
      window.localStorage.setItem(key, value);
    } catch (e) {
      if (e instanceof DOMException && /quota/i.test(e.name + e.message)) {
        throw new BackendError('This browser’s storage is full. Export and delete old responses, or connect Supabase.', 'storage');
      }
      memory.set(key, value);
    }
  },
  remove(key: string) {
    try {
      window.localStorage.removeItem(key);
    } catch {
      memory.delete(key);
    }
  },
};

function readJSON<T>(key: string, fallback: T): T {
  const raw = store.get(key);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

const now = () => new Date().toISOString();
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));

export function createLocalBackend(): Backend {
  // Video questions play videos uploaded into this browser (the builder, its preview and respondents alike).
  setLocalVideoReader(readLocalVideo);
  let videos: VideoStore | null = null;
  const all = (): SurveyRecord[] => readJSON<SurveyRecord[]>(SURVEYS_KEY, []);
  const saveAll = (list: SurveyRecord[]) => store.set(SURVEYS_KEY, JSON.stringify(list));
  const responses = (id: string): SurveyResponse[] => readJSON<SurveyResponse[]>(responsesKey(id), []);
  const headsets = (): LocalHeadset[] => readJSON<LocalHeadset[]>(HEADSETS_KEY, []);
  const saveHeadsets = (list: LocalHeadset[]) => store.set(HEADSETS_KEY, JSON.stringify(list));
  const pagesSeen = (): Record<string, number> => readJSON<Record<string, number>>(HEADSET_PAGES_KEY, {});
  const pageSeen = (code: string) => store.set(HEADSET_PAGES_KEY, JSON.stringify({ ...pagesSeen(), [code]: Date.now() }));
  const update = (id: string, fn: (r: SurveyRecord) => void): SurveyRecord => {
    const list = all();
    const rec = list.find((r) => r.id === id);
    if (!rec) throw new BackendError('This survey no longer exists.', 'not_found');
    fn(rec);
    rec.updatedAt = now();
    saveAll(list);
    return clone(rec);
  };
  const summary = (r: SurveyRecord): SurveySummary => ({
    id: r.id,
    title: r.title,
    status: r.status,
    updatedAt: r.updatedAt,
    publishedAt: r.publishedAt,
    responseCount: responses(r.id).filter((x) => !x.meta?.preview).length,
    deletedAt: r.deletedAt ?? null,
  });
  const purge = (id: string) => {
    saveAll(all().filter((r) => r.id !== id));
    store.remove(responsesKey(id));
    store.remove(codesKey(id));
  };
  // Another window of this browser may have saved since this copy was loaded.
  const checkBase = (id: string, base?: string) => {
    const rec = all().find((r) => r.id === id);
    if (rec && base && rec.updatedAt !== base) throw new BackendError(CONFLICT_MESSAGE, 'conflict');
  };
  const insertResponse = (surveyId: string, data: ResponseData): string => {
    const id = uuid();
    const list = responses(surveyId);
    list.push({ ...clone(data), id, surveyId, createdAt: now() });
    store.set(responsesKey(surveyId), JSON.stringify(list));
    return id;
  };

  return {
    mode: 'local',
    needsAuth: false,
    async currentUser() {
      return { id: 'local', email: null };
    },
    onAuthChange() {
      return () => {};
    },
    async signIn() {},
    async signUp() {
      return { needsConfirmation: false };
    },
    async signOut() {},
    async signupMode() {
      return 'closed';
    },
    async getSignupSettings() {
      return null;
    },
    async setSignupSettings() {
      throw new BackendError('Sign-ups need the Supabase database.', 'storage');
    },

    async listSurveys(): Promise<SurveySummary[]> {
      return all()
        .filter((r) => !r.deletedAt)
        .map(summary)
        .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
    },
    async listDeletedSurveys(): Promise<SurveySummary[]> {
      const cutoff = binCutoff();
      for (const r of all()) if (r.deletedAt && r.deletedAt < cutoff) purge(r.id);
      return all()
        .filter((r) => r.deletedAt)
        .map(summary)
        .sort((a, b) => ((a.deletedAt ?? '') < (b.deletedAt ?? '') ? 1 : -1));
    },
    async restoreSurvey(id) {
      update(id, (r) => {
        r.deletedAt = null;
      });
    },
    async purgeSurvey(id) {
      purge(id);
    },
    async getSurvey(id) {
      const rec = all().find((r) => r.id === id);
      if (!rec) return null;
      return { ...clone(rec), definition: normalizeSurvey(rec.definition, rec.id), published: rec.published ? normalizeSurvey(rec.published, rec.id) : null };
    },
    async createSurvey(def: Survey) {
      const list = all();
      const rec: SurveyRecord = {
        id: def.id,
        title: def.title,
        status: 'draft',
        definition: clone(def),
        published: null,
        publishedAt: null,
        createdAt: now(),
        updatedAt: now(),
      };
      list.push(rec);
      saveAll(list);
      return clone(rec);
    },
    async saveDraft(id, def, base) {
      checkBase(id, base);
      return update(id, (r) => {
        r.definition = clone(def);
        r.title = def.title;
      }).updatedAt;
    },
    async publish(id, def, status, base) {
      checkBase(id, base);
      return update(id, (r) => {
        r.definition = clone(def);
        r.published = clone(def);
        r.publishedAt = now();
        r.title = def.title;
        r.status = status;
      });
    },
    async setStatus(id, status: SurveyStatus, base) {
      const current = !base || all().find((r) => r.id === id)?.updatedAt === base;
      const at = update(id, (r) => {
        r.status = status;
      }).updatedAt;
      return current ? at : null;
    },
    async deleteSurvey(id) {
      update(id, (r) => {
        r.deletedAt = now();
      });
    },

    // Collaborator links need a database other people can reach.
    async listShareLinks() {
      return [];
    },
    async createShareLink() {
      throw new BackendError(SHARING_NEEDS_DATABASE, 'storage');
    },
    async deleteShareLink() {},
    async getSharedSurvey() {
      return null;
    },
    async saveSharedSurvey() {
      throw new BackendError(SHARING_NEEDS_DATABASE, 'storage');
    },

    async getPublicSurvey(id): Promise<PublicSurvey | null> {
      const rec = all().find((r) => r.id === id);
      if (!rec || !rec.published || rec.deletedAt) return null;
      return {
        id: rec.id,
        status: rec.status,
        survey: normalizeSurvey(rec.published, rec.id),
        publishedAt: rec.publishedAt,
        responseCount: responses(id).filter((x) => !x.meta?.preview).length,
      };
    },
    async submitResponse(surveyId, data) {
      const rec = all().find((r) => r.id === surveyId);
      if (!rec || !rec.published || rec.deletedAt) throw new BackendError('Survey not found', 'not_found');
      if (rec.status !== 'open') throw new BackendError('Survey is closed', 'closed');
      const s = rec.published.settings;
      if (s.closeAt && new Date(s.closeAt).getTime() < Date.now()) throw new BackendError('Survey is closed', 'closed');
      if (s.responseLimit && responses(surveyId).filter((x) => !x.meta?.preview).length >= s.responseLimit)
        throw new BackendError('Response limit reached', 'limit');
      return insertResponse(surveyId, { ...data, meta: { ...data.meta, preview: false } });
    },
    async submitPreview(surveyId, data) {
      return insertResponse(surveyId, { ...data, meta: { ...data.meta, preview: true } });
    },
    async assignmentCounts(surveyId, variable) {
      const out: Record<string, number> = {};
      for (const r of responses(surveyId)) {
        if (r.meta?.preview) continue;
        const v = r.embedded?.[variable];
        if (v) out[v] = (out[v] ?? 0) + 1;
      }
      return out;
    },

    async listResponses(surveyId) {
      return responses(surveyId).sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
    },
    async deleteResponses(surveyId, ids) {
      const drop = new Set(ids);
      store.set(responsesKey(surveyId), JSON.stringify(responses(surveyId).filter((r) => !drop.has(r.id))));
    },

    async getCompletionCodes(surveyId) {
      return readJSON<CompletionCodes>(codesKey(surveyId), {});
    },
    async setCompletionCodes(surveyId, codes) {
      if (!all().some((r) => r.id === surveyId)) throw new BackendError('This survey no longer exists.', 'not_found');
      store.set(codesKey(surveyId), JSON.stringify(codes));
    },
    async completionLink(surveyId, responseId) {
      const r = responses(surveyId).find((x) => x.id === responseId);
      const rec = all().find((x) => x.id === surveyId);
      if (!r || r.meta?.preview || !rec || rec.deletedAt) return null;
      const code = readJSON<CompletionCodes>(codesKey(surveyId), {})[r.meta?.status || 'complete'];
      return code && COMPLETION_CODE_RE.test(code) ? completionUrl(code) : null;
    },

    async headsetOpen(surveyId, preview) {
      const rec = all().find((r) => r.id === surveyId);
      if (!rec || rec.deletedAt || (!preview && !rec.published)) throw new BackendError('Survey not found', 'not_found');
      if (!preview && rec.status !== 'open') throw new BackendError('Survey is closed', 'closed');
      const list = headsets().filter((h) => Date.now() - h.createdAt < HEADSET_DAY);
      let code = newCode();
      while (list.some((h) => h.code === code)) code = newCode();
      const h: LocalHeadset = {
        code,
        secret: uuid(),
        number: newNumber(list.map((x) => x.number)),
        surveyId,
        preview,
        lang: (preview ? rec.definition : rec.published!).settings.language,
        seq: 0,
        question: null,
        video: null,
        state: 'waiting',
        report: {},
        device: null,
        joinedAt: null,
        seenAt: null,
        createdAt: Date.now(),
      };
      saveHeadsets([...list, h]);
      // A new preview takes over from the survey's earlier ones (which count again if their page is still open).
      const earlier = new Set(preview ? list.filter((x) => x.preview && x.surveyId === surveyId).map((x) => x.code) : []);
      const live = Object.entries(pagesSeen()).filter(([c]) => list.some((x) => x.code === c) && !earlier.has(c));
      store.set(HEADSET_PAGES_KEY, JSON.stringify(Object.fromEntries(live)));
      pageSeen(code);
      return { code, secret: h.secret, number: h.number };
    },
    async headsetAssign(pairing, questionId, video) {
      const list = headsets();
      const h = list.find((x) => x.code === pairing.code && x.secret === pairing.secret && Date.now() - x.createdAt < HEADSET_DAY);
      if (!h) throw new BackendError('This headset code has expired.', 'not_found');
      pageSeen(h.code);
      if (h.question === questionId && h.state !== 'failed') return h.seq;
      let v: VideoSettings | null = null;
      if (h.preview) v = video ?? null;
      else {
        const rec = all().find((r) => r.id === h.surveyId);
        const q = rec?.published?.blocks.flatMap((b) => b.questions).find((x) => x.id === questionId && x.type === 'video');
        v = q?.video?.delivery === 'headset' ? q.video : null;
      }
      if (!v) throw new BackendError('This video isn’t in the published survey.', 'not_found');
      Object.assign(h, { seq: h.seq + 1, question: questionId, video: clone(v), state: 'waiting', report: {} });
      saveHeadsets(list);
      return h.seq;
    },
    async headsetStatus(pairing) {
      const h = headsets().find((x) => x.code === pairing.code && x.secret === pairing.secret && Date.now() - x.createdAt < HEADSET_DAY);
      if (!h) return null;
      pageSeen(h.code);
      return {
        seq: h.seq,
        question: h.question,
        state: h.state,
        report: h.report,
        joined: h.joinedAt !== null,
        device: h.device,
        seen: h.seenAt === null ? null : Math.max(0, Math.round((Date.now() - h.seenAt) / 1000)),
      };
    },
    async headsetFind(typed, opts) {
      const pages = pagesSeen();
      const rows = headsets()
        .filter((h) => Date.now() - h.createdAt < HEADSET_DAY)
        .map((h) => ({ code: h.code, number: h.number ?? null, word: h.video?.code ?? null, state: h.state, pageSeenAt: pages[h.code] ?? null }));
      return findHeadsetRun(rows, typed, opts);
    },
    async headsetJoin(code, device) {
      const list = headsets();
      const h = list.find((x) => x.code === normalizeCode(code) && Date.now() - x.createdAt < HEADSET_DAY);
      if (!h) return null;
      h.joinedAt ??= Date.now();
      h.seenAt = Date.now();
      // A browser that can't show VR (say, the code typed on the computer by mistake) doesn't
      // replace the headset that joined.
      if (device && !(h.device?.xr && !device.xr)) h.device = device;
      saveHeadsets(list);
      return { seq: h.seq, question: h.question, video: h.video, state: h.state, lang: h.lang, preview: h.preview };
    },
    async headsetReport(code, seq, state, report) {
      if (!REPORTED_STATES.includes(state)) throw new BackendError('Unknown headset state.', 'unknown');
      const list = headsets();
      const h = list.find((x) => x.code === normalizeCode(code) && x.seq === seq && Date.now() - x.createdAt < HEADSET_DAY);
      if (!h) return false;
      if (h.state !== 'ended' || state === 'ended') h.state = state;
      h.report = report;
      h.seenAt = Date.now();
      saveHeadsets(list);
      return true;
    },

    videoStore() {
      videos ??= createLocalVideoStore(() =>
        all().map((r) => ({ surveyId: r.id, title: r.title, binned: !!r.deletedAt, links: [...videoLinks(r.definition), ...videoLinks(r.published)] })),
      );
      return videos;
    },
  };
}
