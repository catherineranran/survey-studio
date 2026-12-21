// Core data model for Survey Studio.
//
// A Survey is a plain JSON document: it can be exported, imported, diffed and
// committed to git. Respondents always see a *published* snapshot of it, so
// editing a live survey never changes what people are answering mid-study.

export type QuestionType =
  | 'single_choice'
  | 'multi_choice'
  | 'dropdown'
  | 'rating_scale'
  | 'matrix'
  | 'short_text'
  | 'long_text'
  | 'number'
  | 'date'
  | 'slider'
  | 'nps'
  | 'rank'
  | 'constant_sum'
  | 'consent'
  | 'text_block'
  | 'video'
  /** Not a question: questions after it start a new page (in blocks shown all on one page). */
  | 'page_break';

export type Lang = 'en' | 'de';

export interface Choice {
  id: string;
  label: string;
  /** Numeric value used in exports (SPSS / R / Stata friendly). */
  code: number;
  /** Shows a text box next to the option ("Other, please specify"). */
  other?: boolean;
  /** Checkbox questions only: selecting it clears every other option ("None of these"). */
  exclusive?: boolean;
}

export type TextFormat = 'any' | 'email' | 'number' | 'url' | 'regex';

export interface Validation {
  format?: TextFormat;
  pattern?: string;
  message?: string;
  minLength?: number | null;
  maxLength?: number | null;
  min?: number | null;
  max?: number | null;
  integer?: boolean;
  minSelected?: number | null;
  maxSelected?: number | null;
  /** Constant sum target (default 100). */
  total?: number | null;
}

export interface Scale {
  min: number;
  max: number;
  step?: number;
  minLabel?: string;
  midLabel?: string;
  maxLabel?: string;
  /** Rating scale: optional label for every point, in order from min to max. */
  pointLabels?: string[];
  /** Rating scale: numbered bubbles or stars. */
  style?: 'numbers' | 'stars';
}

export type Operator =
  | 'answered'
  | 'not_answered'
  | 'is'
  | 'is_not'
  | 'includes'
  | 'excludes'
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'equals_text'
  | 'contains'
  | 'not_contains';

export interface Condition {
  id: string;
  /** A question id, or `param:NAME` for URL parameters and randomizer assignments. */
  source: string;
  /** Matrix questions: which row (statement) the condition looks at. */
  rowId?: string;
  operator: Operator;
  value?: string | number;
}

export interface Logic {
  match: 'all' | 'any';
  conditions: Condition[];
}

/** How a video question shows its video. */
export interface VideoSettings {
  /**
   * A video file on the web (.mp4, .webm, .mov), or the link to a Survey Studio video
   * folder (…/video.json), with `#k=<key>` when its files are encrypted.
   */
  src: string;
  /** The file's name, for a video uploaded from the builder; shown in the builder only. */
  name?: string;
  /** 'flat': an ordinary video. 'wrap': a magic window into a picture that wraps around the viewer. */
  view: 'flat' | 'wrap';
  /** wrap: how far the picture reaches around the viewer, in degrees (140, 180, 360 …). */
  span: number;
  /** wrap: how much of it is visible at once, across, in degrees. */
  fov: number;
  /**
   * wrap: respondents look around only within the central part of the picture this many
   * degrees across (and proportionally high), e.g. 140 to match a 140° video in another
   * condition. Unset: the whole picture.
   */
  reach?: number;
  /** wrap: on phones and tablets, moving the device looks around too. */
  tilt?: boolean;
  /**
   * When it starts playing (the first time, or again after the end), the player fills the
   * browser window; when it ends it goes back to its place on the page, where respondents
   * continue. Unset: it stays on the page unless respondents choose Full screen.
   */
  fillWindow?: boolean;
  /**
   * Where respondents watch it. Unset or 'screen': on the survey page. 'headset': on their
   * own VR headset. The survey page shows a short address and a code; respondents open the
   * address in the headset's browser, enter the code and watch the video there in VR
   * (WebXR), as a picture `span` degrees around them. The survey continues on the
   * computer once the headset reports the end. `fov`, `reach`, `tilt` and `fillWindow`
   * don't apply.
   */
  delivery?: 'screen' | 'headset';
  /**
   * headset: use the video folder's depth layer (video.json `depth`): each eye then sees
   * the picture from its own position, so it looks three-dimensional, with parallax when
   * the head moves. Without it, or for folders without depth, both eyes see the same
   * flat picture at infinity (mono VR180).
   */
  depth?: boolean;
  /**
   * headset: the code respondents type into the headset for this video, as a simple word
   * ("test"). It's the same for everyone; if several respondents wait with the same word at
   * once, the headset asks for the number their survey page shows. Unset: a random code of
   * the respondent's own.
   */
  code?: string;
  /**
   * headset: this video only tests the headset. At its end the headset sends respondents
   * back to the computer to answer some questions first, and says that the survey will guide
   * them to the immersive scenario later. Unset: it asks them to continue on the computer.
   */
  headsetTest?: boolean;
}

/** What the headset reported, for videos watched on a VR headset (`delivery: 'headset'`). */
export interface HeadsetRecord {
  /** The code the survey page showed to type into the headset: the video's code word, or the pairing's own code. */
  code: string;
  /** The headset browser's user agent, e.g. "… OculusBrowser/41.0 … Quest 3 …". */
  ua?: string;
  /** The headset's browser could show VR (WebXR immersive-vr). */
  xr?: boolean;
  /** Played with the depth layer (3D), not as a flat picture. */
  depth?: boolean;
  /** When the video first started and when it ended (ISO times, the headset's clock). */
  started?: string;
  ended?: string;
  /** Seconds spent in VR while the video was on. */
  vrSec?: number;
  /** Times the respondent left VR (or took off the headset) before the end. */
  exits?: number;
  /** How far the head moved in total, and at most from where it started (metres). */
  travel?: number;
  offset?: number;
  /**
   * Times the video was started on the headset: more than 1 when the headset page was
   * reloaded or the video retried, which starts it again. Times and counts add up over
   * attempts; `look` keeps the latest attempt's direction for each second.
   */
  attempts?: number;
  /** Bookkeeping for adding up attempts: the current attempt's start, and the totals before it. */
  run?: string;
  base?: { sec: number; vrSec: number; exits: number; travel: number; held?: number; still?: number; outside?: number; cues?: number; stand?: number };
  // What the virtual experimenter (xr/experimenter.ts) checked and watched.
  /** Headset and browser as the headset page made them out (best effort; `ua` is the source). */
  model?: string;
  browser?: string;
  /** The headset's battery (0..1) when last checked. */
  battery?: number;
  /** Video length (s). */
  dur?: number;
  /** The guided start before the first play: seated, facing the picture, sound heard; how long it took. */
  guide?: {
    seat: 'ok' | 'timeout' | 'no-floor' | null;
    look: 'ok' | 'timeout' | null;
    sound: 'nod' | 'select' | 'timeout' | 'no-audio' | null;
    height: number | null;
    sec: number;
  };
  /** Frames per second drawn while the video played (median), the headset's rate, share of seconds below 85 % of it, longest gap between frames (ms). */
  fps?: number;
  fpsRate?: number;
  fpsLow?: number;
  stallMs?: number;
  /** Seconds the video was held in VR (headset off, menu, or lying still); of these, lying still. */
  held?: number;
  still?: number;
  /** Seconds looking outside the picture; times the arrow back to it appeared. */
  outside?: number;
  cues?: number;
  /** Median eye height above the floor (m) and seconds standing while the video played (where the floor was known). */
  height?: number;
  stand?: number;
}

/** What a video question records for each respondent. */
export interface VideoAnswer {
  /** Seconds of the video played, replays included. */
  sec: number;
  /** Reached the end at least once. */
  end: boolean;
  /**
   * wrap view: where the respondent looked during each second of the video, as
   * [yaw, pitch] in degrees from straight ahead (yaw > 0 right, pitch > 0 up);
   * null for seconds they didn't watch.
   */
  look?: ([number, number] | null)[];
  /** Why the video couldn't be played. Respondents can continue anyway. */
  err?: string;
  /** headset delivery: the pairing and what the headset reported. */
  vr?: HeadsetRecord;
}

export interface Question {
  id: string;
  type: QuestionType;
  /** Column name in exports. Letters, digits and underscores; must be unique. */
  variable: string;
  title: string;
  description?: string;
  required: boolean;
  choices?: Choice[];
  /** Matrix statements. */
  rows?: Choice[];
  /** Matrix scale points. */
  columns?: Choice[];
  scale?: Scale;
  layout?: 'vertical' | 'horizontal';
  randomizeChoices?: boolean;
  randomizeRows?: boolean;
  validation?: Validation;
  placeholder?: string;
  displayLogic?: Logic | null;
  /** Consent: end the survey when the second option ("I do not agree") is chosen. */
  endOnDecline?: boolean;
  declineMessage?: string;
  /** Video questions. `required` means: watched to the end. */
  video?: VideoSettings;
}

export interface Branch {
  id: string;
  logic: Logic;
  /** A block id, or 'end' to finish the survey. */
  target: string;
  /** Recorded as the response status when the survey ends here (e.g. "screened_out"). */
  endTag?: string;
  /** Optional message shown instead of the default end message. */
  endMessage?: string;
  /** Optional redirect for this ending (e.g. a Prolific screen-out link). Supports {{piping}}. */
  endRedirect?: string;
}

export interface Block {
  id: string;
  title: string;
  /** 'single': all questions on one page. 'each': one question per page. */
  pageMode: 'single' | 'each';
  /** Shuffle question order for each respondent. Text blocks stay in place. */
  randomizeQuestions?: boolean;
  /**
   * Chosen in the block's settings: every question must be answered ('forced') or may be
   * skipped ('optional'), and new questions follow. Unset: each question decides itself.
   */
  responses?: 'forced' | 'optional';
  displayLogic?: Logic | null;
  /** Skip logic, evaluated in order after the block is completed. */
  branches: Branch[];
  questions: Question[];
}

/** One branch of a randomizer: a label for the data and the blocks shown, in order. */
export interface RandomizerArm {
  id: string;
  /** Recorded in the data when a respondent gets this branch, e.g. "AI-generated video". */
  label: string;
  /** Blocks shown one after another. Empty is allowed (a "nothing shown" control). */
  blockIds: string[];
}

export interface Randomizer {
  id: string;
  /** Name of the field that stores which branch(es) a respondent got, e.g. "condition". */
  variable: string;
  arms: RandomizerArm[];
  /** How many branches each respondent gets. 1 = classic between-subjects assignment. */
  present: number;
  /** Give the least-used branch to the next respondent, keeping groups even. */
  balance: boolean;
  /** Older survey files listed single blocks here; normalizeSurvey turns them into arms. */
  blockIds?: string[];
}

export interface UrlParam {
  id: string;
  /** Query-string key, e.g. PROLIFIC_PID. Also the field name in exports, logic and piping. */
  name: string;
  /** Respondents without this parameter can't start the survey. */
  required: boolean;
}

export interface SurveySettings {
  language: Lang;
  showProgress: boolean;
  allowBack: boolean;
  numberQuestions: boolean;
  welcomeEnabled: boolean;
  welcomeTitle: string;
  welcomeText: string;
  endTitle: string;
  endMessage: string;
  /** Sends respondents here after they finish. Supports {{piping}}. */
  redirectUrl: string;
  oneResponsePerBrowser: boolean;
  saveProgress: boolean;
  responseLimit: number | null;
  /** ISO timestamp; the survey stops accepting responses after it. */
  closeAt: string | null;
  closedMessage: string;
  accent: string;
  /** Size of all text on respondent pages, relative to the standard size (1). */
  textScale: number;
  /** Colour of the text on respondent pages (#rrggbb); empty for the standard near-black. */
  textColor: string;
}

export interface Survey {
  schema: 1;
  id: string;
  title: string;
  blocks: Block[];
  randomizers: Randomizer[];
  urlParams: UrlParam[];
  settings: SurveySettings;
}

export type SurveyStatus = 'draft' | 'open' | 'closed';

/** What the owner works on: a working copy plus the snapshot respondents see. */
export interface SurveyRecord {
  id: string;
  title: string;
  status: SurveyStatus;
  definition: Survey;
  published: Survey | null;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** Set while the survey is in the bin: nothing about it works until it's restored. */
  deletedAt?: string | null;
}

export interface SurveySummary {
  id: string;
  title: string;
  status: SurveyStatus;
  updatedAt: string;
  publishedAt: string | null;
  responseCount: number;
  deletedAt?: string | null;
}

/** What a respondent's browser is allowed to load. */
export interface PublicSurvey {
  id: string;
  status: SurveyStatus;
  survey: Survey;
  publishedAt: string | null;
  responseCount: number;
}

export type AnswerValue =
  | string
  | number
  | boolean
  | string[]
  | Record<string, string>
  | Record<string, number>
  | VideoAnswer;

export interface ResponseMeta {
  /** 'complete', or the end tag of the branch that ended the survey (e.g. 'screened_out'). */
  status: string;
  startedAt: string;
  submittedAt: string;
  durationSec: number;
  /** Seconds spent on each page, keyed by page key. */
  pageTimes: Record<string, number>;
  /** Page keys on the final path, in order (pages left via Back are not included). */
  path?: string[];
  blockOrder: string[];
  seed: number;
  language: Lang;
  userAgent: string;
  preview: boolean;
  surveyVersion: string | null;
}

export interface ResponseData {
  /** Keyed by question id. */
  answers: Record<string, AnswerValue>;
  /** "Other, please specify" text, keyed by question id. */
  otherText: Record<string, string>;
  /** URL parameters and randomizer assignments. */
  embedded: Record<string, string>;
  meta: ResponseMeta;
}

export interface SurveyResponse extends ResponseData {
  id: string;
  surveyId: string;
  createdAt: string;
}
