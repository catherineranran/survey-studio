// Turns responses into analysis-ready files: wide CSV (labels or numeric codes),
// a codebook, SPSS label syntax and raw JSON.

import { allQuestions, isEmpty, toNumber, videoAnswer } from './engine';
import { toVariable } from './ids';
import { plainText } from './markdown';
import { TYPE_INFO } from './questionTypes';
import type { Choice, Question, Survey, SurveyResponse } from './types';
import { qc } from './xr/experimenter';

export type ValueMode = 'labels' | 'codes';
export type CsvDialect = 'standard' | 'excel_de';

export interface ExportOptions {
  values: ValueMode;
  includePreview: boolean;
  includeTimings: boolean;
  dialect: CsvDialect;
}

export const DEFAULT_EXPORT: ExportOptions = { values: 'codes', includePreview: false, includeTimings: false, dialect: 'standard' };

type Cell = string | number | null;

export interface Column {
  name: string;
  label: string;
  type: string;
  values?: { code: number; label: string }[];
  notes?: string;
  get: (r: SurveyResponse) => Cell;
}

function choiceValues(list?: Choice[]) {
  return (list ?? []).map((c) => ({ code: c.code, label: plainText(c.label) }));
}

/** Column suffix for a code: -99 becomes m99, so the column name stays valid. */
function suffix(code: number): string {
  return String(code).replace('-', 'm').replace('.', '_');
}

function plainTitle(q: Question): string {
  return plainText(q.title).replace(/\s+/g, ' ').trim();
}

export function questionColumns(q: Question, mode: ValueMode): Column[] {
  const v = q.variable;
  const title = plainTitle(q);
  const type = TYPE_INFO[q.type].label;
  const a = (r: SurveyResponse) => r.answers[q.id];
  const pick = (list: Choice[] | undefined, id: unknown): Cell => {
    const c = list?.find((x) => x.id === id);
    if (!c) return null;
    return mode === 'codes' ? c.code : plainText(c.label);
  };
  const otherCol: Column[] = q.choices?.some((c) => c.other)
    ? [{ name: `${v}_other`, label: `${title} (other, specified)`, type: 'Text', get: (r) => r.otherText?.[q.id] ?? null }]
    : [];

  switch (q.type) {
    case 'text_block':
    case 'page_break':
      return [];
    case 'video': {
      const va = (r: SurveyResponse) => videoAnswer(a(r));
      const ended = [
        { code: 1, label: 'Watched to the end' },
        { code: 0, label: 'Stopped before the end' },
      ];
      const cols: Column[] = [
        { name: `${v}_sec`, label: `${title} (seconds played)`, type, notes: 'Seconds of the video played, replays included; empty if it wasn’t played', get: (r) => va(r)?.sec ?? null },
        {
          name: `${v}_end`,
          label: `${title} (watched to the end)`,
          type,
          values: ended,
          get: (r) => {
            const x = va(r);
            if (!x) return null;
            return mode === 'codes' ? (x.end ? 1 : 0) : ended[x.end ? 0 : 1].label;
          },
        },
      ];
      if (q.video?.view === 'wrap' || q.video?.delivery === 'headset')
        cols.push({
          name: `${v}_look`,
          label: `${title} (where they looked, each second)`,
          type,
          notes: 'JSON list with one [yaw, pitch] per second of the video, in degrees from straight ahead (yaw > 0 right, pitch > 0 up); null for seconds not watched',
          get: (r) => {
            const look = va(r)?.look;
            return look ? JSON.stringify(look) : null;
          },
        });
      cols.push({ name: `${v}_error`, label: `${title} (playback problem)`, type, notes: 'Why the video couldn’t be played; empty when it played', get: (r) => va(r)?.err ?? null });
      if (q.video?.delivery === 'headset') {
        const vr = (r: SurveyResponse) => va(r)?.vr;
        const yesNo = (x: boolean | undefined) => (x === undefined ? null : mode === 'codes' ? (x ? 1 : 0) : x ? 'Yes' : 'No');
        const yn = [
          { code: 1, label: 'Yes' },
          { code: 0, label: 'No' },
        ];
        cols.push(
          { name: `${v}_vr_code`, label: `${title} (headset code)`, type: 'Text', notes: 'The code the survey page showed for the headset: the video’s code word, or the respondent’s own random code', get: (r) => vr(r)?.code || null },
          { name: `${v}_vr_device`, label: `${title} (headset browser)`, type: 'Text', notes: 'User agent of the browser that played the video, e.g. … OculusBrowser … Quest 3', get: (r) => vr(r)?.ua ?? null },
          { name: `${v}_vr_capable`, label: `${title} (browser could show VR)`, type, values: yn, get: (r) => yesNo(vr(r)?.xr) },
          { name: `${v}_vr_depth`, label: `${title} (played in 3D from depth)`, type, values: yn, get: (r) => yesNo(vr(r)?.depth) },
          { name: `${v}_vr_time`, label: `${title} (seconds in VR)`, type, notes: 'Seconds in VR while the video played', get: (r) => vr(r)?.vrSec ?? null },
          { name: `${v}_vr_exits`, label: `${title} (times VR was left)`, type, notes: 'Times the respondent left VR or took the headset off before the end', get: (r) => vr(r)?.exits ?? null },
          { name: `${v}_vr_attempts`, label: `${title} (times started on the headset)`, type, notes: 'Times the video was started on the headset: more than 1 if the headset page was reloaded or the video retried (seconds, time in VR, exits and head travel are totals over attempts)', get: (r) => vr(r)?.attempts ?? null },
          { name: `${v}_vr_travel`, label: `${title} (head travel, m)`, type, notes: 'How far the head moved in total while the video played, in metres (from positions 0.1 s apart)', get: (r) => vr(r)?.travel ?? null },
          { name: `${v}_vr_offset`, label: `${title} (head offset, m)`, type, notes: 'Furthest the head got from where it was when the picture was placed in front of the respondent (on entering VR), in metres', get: (r) => vr(r)?.offset ?? null },
          { name: `${v}_vr_started`, label: `${title} (started in the headset)`, type: 'Text', notes: 'ISO time, the headset’s clock', get: (r) => vr(r)?.started ?? null },
          { name: `${v}_vr_ended`, label: `${title} (ended in the headset)`, type: 'Text', notes: 'ISO time, the headset’s clock', get: (r) => vr(r)?.ended ?? null },
        );
        // The virtual experimenter's checks (xr/experimenter.ts).
        const verdict = (r: SurveyResponse) => {
          const x = va(r);
          if (!x || !x.vr) return null;
          return qc({ dur: x.vr.dur, sec: x.sec, end: x.end, look: x.look, span: q.video?.span ?? 180, fpsLow: x.vr.fpsLow, still: x.vr.still, stand: x.vr.stand, exits: x.vr.exits, sound: x.vr.guide?.sound });
        };
        cols.push(
          { name: `${v}_vr_model`, label: `${title} (headset model)`, type: 'Text', notes: 'Headset as the headset page made it out from its browser, e.g. Meta Quest 3 (best effort; _vr_device has the full user agent)', get: (r) => vr(r)?.model ?? null },
          { name: `${v}_vr_seat`, label: `${title} (seated check)`, type: 'Text', notes: 'Guided start in VR: ok = eye height at most 1.45 m above the floor (seated) for 1 s; timeout = not confirmed within 15 s; no-floor = the headset didn’t know the floor, so not checked', get: (r) => vr(r)?.guide?.seat ?? null },
          { name: `${v}_vr_facing`, label: `${title} (facing check)`, type: 'Text', notes: 'Guided start: ok = looked straight ahead and held still for 1.5 s, and the picture was placed there; timeout = placed after 15 s anyway', get: (r) => vr(r)?.guide?.look ?? null },
          { name: `${v}_vr_sound`, label: `${title} (sound check)`, type: 'Text', notes: 'Guided start: nod = nodded when a recorded voice asked them to (the panel doesn’t say it, so they heard it); select = pressed the trigger or pinched instead; timeout = no answer within 27 s; no-audio = the voice couldn’t play; empty = no check before this video (it had worked before)', get: (r) => vr(r)?.guide?.sound ?? null },
          { name: `${v}_vr_guide_time`, label: `${title} (guided start, s)`, type, notes: 'Seconds the guided start took', get: (r) => vr(r)?.guide?.sec ?? null },
          { name: `${v}_vr_height`, label: `${title} (eye height, m)`, type, notes: 'Median eye height above the floor while the video played, in metres (seated about 1.0–1.4, standing above 1.55); empty if the headset didn’t know the floor', get: (r) => vr(r)?.height ?? null },
          { name: `${v}_vr_standing`, label: `${title} (seconds standing)`, type, notes: 'Seconds with the eye height above 1.55 m while the video played', get: (r) => vr(r)?.stand ?? null },
          { name: `${v}_vr_fps`, label: `${title} (frames per second)`, type, notes: 'Median frames per second drawn in VR while the video played', get: (r) => vr(r)?.fps ?? null },
          { name: `${v}_vr_fps_rate`, label: `${title} (headset frame rate)`, type, notes: 'The headset’s display rate in frames per second, as its browser reported it (or the common rate nearest to the fastest seconds)', get: (r) => vr(r)?.fpsRate ?? null },
          { name: `${v}_vr_stutter`, label: `${title} (share of seconds stuttering)`, type, notes: 'Share of the seconds (0–1) in which fewer than 85% of the headset’s frames were drawn', get: (r) => vr(r)?.fpsLow ?? null },
          { name: `${v}_vr_stall`, label: `${title} (longest frame gap, ms)`, type, notes: 'Longest gap between two frames while the video played, in milliseconds', get: (r) => vr(r)?.stallMs ?? null },
          { name: `${v}_vr_held`, label: `${title} (seconds held)`, type, notes: 'Seconds the video was held in VR: headset taken off, its menu opened, or the headset lying still', get: (r) => vr(r)?.held ?? null },
          { name: `${v}_vr_still`, label: `${title} (seconds held, headset still)`, type, notes: 'Of those, seconds held because the headset lay perfectly still (moved under 1.5 mm and 0.15° for 10 s: not worn)', get: (r) => vr(r)?.still ?? null },
          { name: `${v}_vr_outside`, label: `${title} (seconds looking outside the picture)`, type, notes: 'Seconds the head pointed more than 10° past the picture’s edge', get: (r) => vr(r)?.outside ?? null },
          { name: `${v}_vr_cues`, label: `${title} (arrows back to the picture)`, type, notes: 'Times an arrow back to the picture appeared (after 5 s looking outside it)', get: (r) => vr(r)?.cues ?? null },
          { name: `${v}_vr_in_picture`, label: `${title} (share of seconds looking at the picture)`, type, notes: 'Share of the watched seconds (0–1) in which the head pointed at the picture, up to 10° past its edge (from _look)', get: (r) => verdict(r)?.inPicture ?? null },
          { name: `${v}_vr_qc`, label: `${title} (experimenter’s verdict)`, type: 'Text', notes: 'ok, or check when a serious flag (not-to-end, looked-away, stutter, headset-still) puts this video’s data in doubt', get: (r) => verdict(r)?.verdict ?? null },
          {
            name: `${v}_vr_flags`,
            label: `${title} (experimenter’s flags)`,
            type: 'Text',
            notes: 'Comma-separated. Serious: not-to-end (under 95% watched, or no end), looked-away (under 75% of watched seconds at the picture), stutter (over 10% of seconds below 85% of the frame rate), headset-still (held because it lay still). For information: stood-up (over 10 s standing), left-vr (left VR before the end), no-sound-check (the sound check didn’t confirm sound)',
            get: (r) => {
              const x = verdict(r);
              return x ? x.flags.join(',') : null;
            },
          },
        );
      }
      return cols;
    }
    case 'single_choice':
    case 'dropdown':
    case 'consent':
      return [{ name: v, label: title, type, values: choiceValues(q.choices), get: (r) => pick(q.choices, a(r)) }, ...otherCol];
    case 'multi_choice': {
      if (mode === 'labels') {
        return [
          {
            name: v,
            label: title,
            type,
            notes: 'Selected options, separated by "; "',
            get: (r) => {
              const arr = a(r);
              if (!Array.isArray(arr) || !arr.length) return null;
              return arr.map((id) => plainText(q.choices?.find((c) => c.id === id)?.label)).filter(Boolean).join('; ');
            },
          },
          ...otherCol,
        ];
      }
      return [
        ...(q.choices ?? []).map<Column>((c) => ({
          name: `${v}_${suffix(c.code)}`,
          label: `${title}: ${plainText(c.label)}`,
          type,
          values: [
            { code: 1, label: 'Selected' },
            { code: 0, label: 'Not selected' },
          ],
          notes: 'Empty when the question was not shown',
          get: (r) => {
            const arr = a(r);
            if (!Array.isArray(arr)) return null;
            return arr.includes(c.id) ? 1 : 0;
          },
        })),
        ...otherCol,
      ];
    }
    case 'matrix':
      return (q.rows ?? []).map<Column>((row) => ({
        name: `${v}_${suffix(row.code)}`,
        label: `${title}: ${plainText(row.label)}`,
        type,
        values: choiceValues(q.columns),
        get: (r) => pick(q.columns, (a(r) as Record<string, string> | undefined)?.[row.id]),
      }));
    case 'rank':
      return (q.choices ?? []).map<Column>((c) => ({
        name: `${v}_${suffix(c.code)}`,
        label: `${title}: ${plainText(c.label)}`,
        type,
        notes: 'Rank position, 1 = top',
        get: (r) => {
          const arr = a(r);
          if (!Array.isArray(arr)) return null;
          const i = arr.indexOf(c.id);
          return i < 0 ? null : i + 1;
        },
      }));
    case 'constant_sum':
      return (q.choices ?? []).map<Column>((c) => ({
        name: `${v}_${suffix(c.code)}`,
        label: `${title}: ${plainText(c.label)}`,
        type,
        notes: `Points allocated (target total ${q.validation?.total ?? 100})`,
        get: (r) => {
          const rec = a(r) as Record<string, number> | undefined;
          if (!rec) return null;
          return toNumber(rec[c.id]) ?? 0;
        },
      }));
    case 'rating_scale': {
      const s = q.scale ?? { min: 1, max: 5 };
      const values = [];
      for (let x = s.min, i = 0; x <= s.max; x++, i++) {
        const label = plainText(s.pointLabels?.[i] || (x === s.min ? s.minLabel : x === s.max ? s.maxLabel : '') || '');
        values.push({ code: x, label });
      }
      return [
        {
          name: v,
          label: title,
          type,
          values: values.filter((x) => x.label),
          get: (r) => {
            const n = toNumber(a(r));
            if (n === null) return null;
            if (mode === 'labels') return plainText(s.pointLabels?.[n - s.min]) || n;
            return n;
          },
        },
      ];
    }
    case 'nps':
    case 'slider':
    case 'number':
      return [{ name: v, label: title, type, get: (r) => toNumber(a(r)) }];
    case 'short_text':
    case 'long_text':
    case 'date':
      return [{ name: v, label: title, type, get: (r) => (isEmpty(a(r)) ? null : String(a(r))) }];
  }
}

export const SYSTEM_COLUMNS = ['response_id', 'submitted_at', 'started_at', 'duration_sec', 'status', 'preview'];

export function buildColumns(survey: Survey, opts: Pick<ExportOptions, 'values' | 'includePreview' | 'includeTimings'>, dedupe = true): Column[] {
  const cols: Column[] = [
    { name: 'response_id', label: 'Response ID', type: 'System', get: (r) => r.id },
    { name: 'submitted_at', label: 'Submitted at (UTC, server time)', type: 'System', get: (r) => r.createdAt || r.meta?.submittedAt || null },
    { name: 'started_at', label: 'Started at (UTC)', type: 'System', get: (r) => r.meta?.startedAt ?? null },
    { name: 'duration_sec', label: 'Time from start to submit, in seconds', type: 'System', get: (r) => r.meta?.durationSec ?? null },
    {
      name: 'status',
      label: 'How the survey ended',
      type: 'System',
      notes: '"complete", "declined_consent", or the end tag of a skip-logic rule',
      get: (r) => r.meta?.status ?? 'complete',
    },
  ];
  if (opts.includePreview) cols.push({ name: 'preview', label: 'Test response from preview', type: 'System', values: [{ code: 1, label: 'Preview' }, { code: 0, label: 'Live' }], get: (r) => (r.meta?.preview ? 1 : 0) });
  for (const p of survey.urlParams) cols.push({ name: p.name, label: `URL parameter ${p.name}`, type: 'URL parameter', get: (r) => r.embedded?.[p.name] ?? null });
  for (const z of survey.randomizers) {
    const names = z.arms.map((a) => `"${a.label}"`).join(', ');
    const several = z.present > 1 ? '; respondents got several, separated by "|" in the order shown' : '';
    cols.push({
      name: z.variable,
      label: z.present > 1 ? 'Randomizer: branches given' : 'Randomizer: branch given',
      type: 'Randomizer',
      notes: `One of ${names}${several}`,
      get: (r) => r.embedded?.[z.variable] ?? null,
    });
  }
  for (const q of allQuestions(survey)) cols.push(...questionColumns(q, opts.values));
  if (opts.includeTimings) {
    for (const b of survey.blocks) {
      cols.push({
        name: `time_${toVariable(b.title, 'block')}`,
        label: `Seconds spent in block “${b.title}”`,
        type: 'Timing',
        get: (r) => {
          const pt = r.meta?.pageTimes ?? {};
          const onPath = r.meta?.path ? new Set(r.meta.path) : null;
          let total = 0;
          let seen = false;
          for (const [k, s] of Object.entries(pt)) {
            if (onPath && !onPath.has(k)) continue; // time on pages the respondent backed out of
            if (k === b.id || k.startsWith(`${b.id}:`)) {
              total += s;
              seen = true;
            }
          }
          return seen ? Math.round(total * 10) / 10 : null;
        },
      });
    }
  }
  if (!dedupe) return cols;
  // Column names must be unique for analysis software (the survey checker reports clashes).
  const taken = new Set<string>();
  for (const c of cols) {
    let name = c.name;
    for (let k = 2; taken.has(name.toLowerCase()); k++) name = `${c.name}_${k}`;
    taken.add(name.toLowerCase());
    c.name = name;
  }
  return cols;
}

export function filterResponses(responses: SurveyResponse[], includePreview: boolean): SurveyResponse[] {
  return includePreview ? responses : responses.filter((r) => !r.meta?.preview);
}

/** One CSV cell. Guards against spreadsheet formula injection in free-text answers. */
export function csvCell(v: Cell, dialect: CsvDialect = 'standard'): string {
  if (v === null || v === undefined) return '';
  let s: string;
  if (typeof v === 'number') {
    s = String(v);
    if (dialect === 'excel_de') s = s.replace('.', ',');
  } else {
    s = typeof v === 'string' ? v : JSON.stringify(v);
    if (/^[=+\-@\t\r]/.test(s) && toNumber(s) === null) s = `'${s}`;
  }
  const sep = dialect === 'excel_de' ? ';' : ',';
  if (s.includes(sep) || /["\n\r]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function toCSV(rows: Cell[][], dialect: CsvDialect = 'standard'): string {
  const sep = dialect === 'excel_de' ? ';' : ',';
  // The BOM makes Excel read UTF-8 (umlauts, accents) correctly.
  return '﻿' + rows.map((r) => r.map((c) => csvCell(c, dialect)).join(sep)).join('\r\n') + '\r\n';
}

export function responsesTable(survey: Survey, responses: SurveyResponse[], opts: ExportOptions): { columns: Column[]; rows: Cell[][] } {
  const columns = buildColumns(survey, opts);
  const rows = filterResponses(responses, opts.includePreview).map((r) => columns.map((c) => c.get(r)));
  return { columns, rows };
}

export function responsesToCSV(survey: Survey, responses: SurveyResponse[], opts: ExportOptions): string {
  const { columns, rows } = responsesTable(survey, responses, opts);
  return toCSV([columns.map((c) => c.name), ...rows], opts.dialect);
}

/* ---------------------------------------------------------------- codebook */

export function codebookRows(survey: Survey, opts: Pick<ExportOptions, 'values' | 'includePreview' | 'includeTimings'>): string[][] {
  const cols = buildColumns(survey, opts);
  return [
    ['variable', 'label', 'type', 'values', 'notes'],
    ...cols.map((c) => [c.name, c.label, c.type, (c.values ?? []).map((x) => `${x.code} = ${x.label}`).join('; '), c.notes ?? '']),
  ];
}

export function codebookCSV(survey: Survey, opts: ExportOptions): string {
  return toCSV(codebookRows(survey, opts), opts.dialect);
}

export function codebookMarkdown(survey: Survey, opts: Pick<ExportOptions, 'values' | 'includePreview' | 'includeTimings'>): string {
  const rows = codebookRows(survey, opts);
  const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
  const lines = [
    `# Codebook: ${survey.title}`,
    '',
    `Generated by Survey Studio on ${new Date().toISOString().slice(0, 10)}. Values are exported as ${opts.values === 'codes' ? 'numeric codes' : 'labels'}.`,
    '',
    `| ${rows[0].join(' | ')} |`,
    `| ${rows[0].map(() => '---').join(' | ')} |`,
    ...rows.slice(1).map((r) => `| ${r.map(esc).join(' | ')} |`),
    '',
  ];
  return lines.join('\n');
}

/** SPSS syntax that applies variable and value labels after importing the CSV with numeric codes. */
export function spssSyntax(survey: Survey, opts: Pick<ExportOptions, 'includePreview' | 'includeTimings'>): string {
  const cols = buildColumns(survey, { ...opts, values: 'codes' });
  const q = (s: string) => `'${s.replace(/\s+/g, ' ').slice(0, 240).replace(/'/g, "''")}'`;
  const out = [`* SPSS labels for "${survey.title.replace(/"/g, "'")}", generated by Survey Studio.`, '* Import the CSV exported with numeric codes first, then run this syntax.', ''];
  out.push('VARIABLE LABELS');
  out.push('  ' + cols.map((c) => `${c.name} ${q(c.label)}`).join('\n  /') + '.');
  const withValues = cols.filter((c) => c.values?.length);
  if (withValues.length) {
    out.push('', 'VALUE LABELS');
    out.push('  ' + withValues.map((c) => `${c.name} ${c.values!.map((v) => `${v.code} ${q(v.label)}`).join(' ')}`).join('\n  /') + '.');
  }
  out.push('EXECUTE.', '');
  return out.join('\n');
}

/**
 * The survey without the keys of encrypted videos, for files that may be shared with the
 * data (an open-data repository shouldn't hand out the stimuli). Survey backups keep them.
 */
export function withoutVideoKeys(survey: Survey): Survey {
  const copy: Survey = JSON.parse(JSON.stringify(survey));
  for (const b of copy.blocks) for (const q of b.questions) if (q.video?.src) q.video.src = q.video.src.replace(/#.*$/, '');
  return copy;
}

export function responsesJSON(survey: Survey, responses: SurveyResponse[], includePreview: boolean): string {
  return JSON.stringify({ survey: withoutVideoKeys(survey), responses: filterResponses(responses, includePreview), exportedAt: new Date().toISOString() }, null, 2);
}

export function fileSlug(title: string): string {
  return (
    title
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 50) || 'survey'
  );
}
