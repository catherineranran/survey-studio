import type { HeadsetDevice, HeadsetFound, HeadsetPairing, HeadsetReport, HeadsetState, HeadsetStatus, HeadsetTask } from '../headset';
import type { CompletionCodes } from '../prolific';
import type {
  PublicSurvey,
  ResponseData,
  Survey,
  SurveyRecord,
  SurveyResponse,
  SurveyStatus,
  SurveySummary,
  VideoSettings,
} from '../types';

export interface AuthUser {
  id: string;
  email: string | null;
}

/** Who may create their own account: nobody, people with the invite link, or anyone. */
export type SignupMode = 'closed' | 'invite' | 'open';

export interface SignupSettings {
  mode: SignupMode;
  code: string | null;
}

/** What a collaborator link lets people do in the builder. */
export type ShareRole = 'view' | 'edit';

/** A link that opens a survey's builder for someone else, without an account. */
export interface ShareLink {
  token: string;
  role: ShareRole;
  createdAt: string;
}

/** A survey opened through a collaborator link. `record.published` is always null. */
export interface SharedSurvey {
  role: ShareRole;
  record: SurveyRecord;
}

/** The video links one of your surveys uses, in its working copy or its published version. */
export interface SurveyVideoLinks {
  surveyId: string;
  title: string;
  /** In the bin. */
  binned: boolean;
  links: string[];
}

/**
 * Where videos uploaded from the builder are kept: Supabase Storage ('online': a public
 * bucket respondents' browsers download from) or, without a database, this browser
 * ('browser'). An upload is a folder of files: encrypted parts and a video.json manifest.
 */
export interface VideoStore {
  where: 'online' | 'browser';
  /** Stores one file of an upload. Rejects with an AbortError when `signal` aborts, with code 'network' when trying again may help. */
  put(uploadId: string, name: string, data: Uint8Array, type: string, opts?: { onProgress?: (sent: number) => void; signal?: AbortSignal }): Promise<void>;
  /** The address of a file of an upload, as video links use it. */
  url(uploadId: string, name: string): Promise<string>;
  /** Your uploads (their ids). */
  list(): Promise<string[]>;
  /** Deletes an upload's files for good. */
  remove(uploadId: string): Promise<void>;
  /** The video links of all your surveys, the bin included, to tell which uploads are in use. */
  uses(): Promise<SurveyVideoLinks[]>;
}

/**
 * Everything the app needs from storage. Two implementations:
 * - local: the browser's own storage, no setup, for building and testing on one device
 * - supabase: a Postgres database, for collecting responses from anyone with the link
 */
export interface Backend {
  mode: 'local' | 'supabase';
  /** Whether the builder needs a signed-in user. */
  needsAuth: boolean;

  currentUser(): Promise<AuthUser | null>;
  onAuthChange(cb: (user: AuthUser | null) => void): () => void;
  signIn(email: string, password: string): Promise<void>;
  signUp(email: string, password: string, inviteCode?: string): Promise<{ needsConfirmation: boolean }>;
  signOut(): Promise<void>;
  /** Public: whether the sign-in page offers "Create an account". */
  signupMode(): Promise<SignupMode>;
  /** Admins only; null for everyone else. */
  getSignupSettings(): Promise<SignupSettings | null>;
  /** Admins only. `newCode` replaces the invite code, so earlier links stop working. */
  setSignupSettings(mode: SignupMode, newCode: boolean): Promise<SignupSettings>;

  listSurveys(): Promise<SurveySummary[]>;
  getSurvey(id: string): Promise<SurveyRecord | null>;
  createSurvey(def: Survey): Promise<SurveyRecord>;
  /**
   * Saves the working copy and returns its new `updatedAt`. Respondents don't see it until
   * it's published. `base` is the `updatedAt` this copy was loaded or last saved with: if
   * someone saved in between (another window, a collaborator), nothing is written and it
   * fails with code 'conflict'. Without `base` it overwrites whatever is stored.
   */
  saveDraft(id: string, def: Survey, base?: string): Promise<string>;
  /** Same `base` rule as saveDraft. */
  publish(id: string, def: Survey, status: SurveyStatus, base?: string): Promise<SurveyRecord>;
  /**
   * Always changes the status. Returns the new `updatedAt`, or null when someone had saved
   * since `base` (so the caller keeps its older `base` and a later save still notices).
   */
  setStatus(id: string, status: SurveyStatus, base?: string): Promise<string | null>;
  /**
   * Moves a survey to the bin. While it's there its respondent and collaborator links
   * don't work; restoring brings everything back, responses included.
   */
  deleteSurvey(id: string): Promise<void>;
  /** The bin, most recently deleted first. Surveys deleted over BIN_DAYS ago are deleted for good on the way. */
  listDeletedSurveys(): Promise<SurveySummary[]>;
  restoreSurvey(id: string): Promise<void>;
  /** Deletes a survey and its responses for good. */
  purgeSurvey(id: string): Promise<void>;

  /** Owners: the collaborator links of a survey. */
  listShareLinks(surveyId: string): Promise<ShareLink[]>;
  createShareLink(surveyId: string, role: ShareRole): Promise<ShareLink>;
  /** The link stops working at once. */
  deleteShareLink(token: string): Promise<void>;
  /** Anyone with a collaborator link, signed in or not. Null for a link that doesn't (or no longer) work. */
  getSharedSurvey(token: string): Promise<SharedSurvey | null>;
  /** Edit links only. Same `base` rule as saveDraft. */
  saveSharedSurvey(token: string, def: Survey, base?: string): Promise<string>;

  /** Respondent side: the published snapshot only. */
  getPublicSurvey(id: string): Promise<PublicSurvey | null>;
  submitResponse(surveyId: string, data: ResponseData): Promise<string>;
  /** Test responses from the builder's preview, flagged as preview. */
  submitPreview(surveyId: string, data: ResponseData): Promise<string>;
  /** Completed responses per randomizer value, for balanced assignment. */
  assignmentCounts(surveyId: string, variable: string): Promise<Record<string, number>>;

  listResponses(surveyId: string): Promise<SurveyResponse[]>;
  deleteResponses(surveyId: string, ids: string[]): Promise<void>;

  /** Videos uploaded from the builder (survey owners only). */
  videoStore(): VideoStore;

  /**
   * The survey's Prolific completion codes (owners only). They're kept apart from the survey,
   * so respondents can't read them; changes apply straight away, without publishing.
   */
  getCompletionCodes(surveyId: string): Promise<CompletionCodes>;
  setCompletionCodes(surveyId: string, codes: CompletionCodes): Promise<void>;
  /** After a response is stored: the Prolific completion link for the ending it reached, or null. */
  completionLink(surveyId: string, responseId: string): Promise<string | null>;

  /**
   * Videos watched on a VR headset (lib/headset.ts). The survey page opens a pairing for a
   * respondent's run: published, open surveys only, or with `preview` the owner's own
   * survey (its videos then come from the page, not the published version).
   */
  headsetOpen(surveyId: string, preview: boolean): Promise<HeadsetPairing>;
  /**
   * Puts a headset video question on the pairing and returns its number (seq). The same
   * question again changes nothing, unless the headset reported that it failed. `video`
   * counts for previews only.
   */
  headsetAssign(pairing: HeadsetPairing, questionId: string, video?: VideoSettings): Promise<number>;
  /** Null for a pairing that has expired (a day after it was opened). Asking also tells the headset page that the survey page is open. */
  headsetStatus(pairing: HeadsetPairing): Promise<HeadsetStatus | null>;
  /**
   * The headset page: the pairing a typed code means (lib/headset.ts findHeadsetRun).
   * `known`: the pairing this headset joined last; `number`: the respondent's pick. Null
   * when no survey page waits with this code.
   */
  headsetFind(typed: string, opts?: { known?: string | null; number?: number | null }): Promise<HeadsetFound | null>;
  /** The headset page: what to play now. Null for a code that doesn't (or no longer) work. */
  headsetJoin(code: string, device: HeadsetDevice): Promise<HeadsetTask | null>;
  /** The headset page: how the video `seq` is going. False if the survey has moved on to another video. */
  headsetReport(code: string, seq: number, state: HeadsetState, report: HeadsetReport): Promise<boolean>;
}

/** How long deleted surveys stay in the bin. */
export const BIN_DAYS = 30;
export const binCutoff = (now = Date.now()) => new Date(now - BIN_DAYS * 86_400_000).toISOString();

export const CONFLICT_MESSAGE = 'Someone else saved this survey in the meantime.';
export const SHARING_NEEDS_DATABASE = 'Sharing with collaborators needs the Supabase database.';

export class BackendError extends Error {
  /** 'conflict': someone else saved first. 'setup': the database needs the latest schema.sql. */
  code: 'closed' | 'limit' | 'not_found' | 'network' | 'auth' | 'storage' | 'conflict' | 'setup' | 'unknown';
  constructor(message: string, code: BackendError['code'] = 'unknown') {
    super(message);
    this.code = code;
  }
}
