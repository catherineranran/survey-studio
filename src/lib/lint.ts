// The survey checker: catches problems before respondents (or your data) do.

import { READABLE, accentContrast, textContrast } from './appearance';
import { allQuestions } from './engine';
import { buildColumns } from './export';
import { placeOf } from './flow';
import { parseVideoLink } from './video';
import { RESERVED_NAMES, VARIABLE_RE } from './ids';
import { TYPE_INFO } from './questionTypes';
import { visibleCompletionCodes } from './prolific';
import type { Logic, Question, Survey } from './types';

export interface Issue {
  level: 'error' | 'warning';
  message: string;
  questionId?: string;
  blockId?: string;
}

export function lintSurvey(s: Survey): Issue[] {
  const issues: Issue[] = [];
  const err = (message: string, where: Partial<Issue> = {}) => issues.push({ level: 'error', message, ...where });
  const warn = (message: string, where: Partial<Issue> = {}) => issues.push({ level: 'warning', message, ...where });

  const questions = allQuestions(s);
  const position = new Map(questions.map((q, i) => [q.id, i]));
  const blockOf = new Map(s.blocks.flatMap((b) => b.questions.map((q) => [q.id, b.id] as const)));
  const blockPos = new Map(s.blocks.map((b, i) => [b.id, i]));

  if (!questions.some((q) => TYPE_INFO[q.type].answerable)) err('Add at least one question respondents can answer.');

  // Headset videos: the headset plays one at a time, so each needs a page of its own.
  for (const b of s.blocks) {
    const headset = (q: Question) => q.type === 'video' && q.video?.delivery === 'headset';
    if (b.pageMode === 'each' || b.questions.filter(headset).length < 2) continue;
    let onPage = 0;
    let shared = !!b.randomizeQuestions; // shuffled questions can move between pages
    for (const q of b.questions) {
      if (q.type === 'page_break') onPage = 0;
      else if (headset(q) && ++onPage > 1) shared = true;
    }
    if (shared)
      warn(
        `“${b.title}” can show two headset videos on one page${b.randomizeQuestions ? ' (its questions are shuffled)' : ''}, but the headset plays one at a time. Give each its own page: a page break between them, or one question per page${b.randomizeQuestions ? ' without shuffling' : ''}.`,
        { blockId: b.id },
      );
  }

  // Appearance: colours people can read.
  const textRatio = textContrast(s.settings);
  if (textRatio < READABLE)
    warn(`The text colour is hard to read on the white page (contrast ${textRatio.toFixed(1)} : 1). Choose a darker one in Settings, Appearance.`);
  const accentRatio = accentContrast(s.settings);
  if (accentRatio < READABLE)
    warn(`White text on the accent colour is hard to read (contrast ${accentRatio.toFixed(1)} : 1). Choose a darker accent in Settings, Appearance.`);

  // Variable names
  const names = new Map<string, string>();
  const claim = (name: string, owner: string, where: Partial<Issue>) => {
    const key = name.toLowerCase();
    if (names.has(key)) err(`The name “${name}” is used twice (${names.get(key)} and ${owner}). Export columns need unique names.`, where);
    else names.set(key, owner);
  };
  for (const q of questions) {
    if (!TYPE_INFO[q.type].answerable) continue;
    const where = { questionId: q.id };
    if (!q.variable) err('A question has no variable name.', where);
    else if (!VARIABLE_RE.test(q.variable)) err(`“${q.variable}” isn’t a valid variable name. Use letters, digits and underscores, starting with a letter.`, where);
    else if (RESERVED_NAMES.has(q.variable.toLowerCase())) err(`“${q.variable}” is reserved for a column every export has. Rename the question.`, where);
    else claim(q.variable, `question ${q.variable}`, where);
  }
  for (const p of s.urlParams) {
    if (!VARIABLE_RE.test(p.name)) err(`URL parameter “${p.name}” isn’t a valid name.`);
    else claim(p.name, `URL parameter ${p.name}`, {});
  }
  for (const r of s.randomizers) {
    if (!VARIABLE_RE.test(r.variable)) err(`Randomizer name “${r.variable}” isn’t a valid name.`);
    else claim(r.variable, `randomizer ${r.variable}`, {});
  }

  // Questions
  for (const q of questions) {
    if (q.type === 'page_break') continue;
    const where = { questionId: q.id };
    const label = q.variable || 'A text block';
    if (!q.title.trim() && q.type !== 'text_block') warn(`${label} has no question text.`, where);
    const needsChoices = ['single_choice', 'multi_choice', 'dropdown', 'rank', 'constant_sum'].includes(q.type);
    if (needsChoices && (q.choices?.length ?? 0) < 2) err(`${label} needs at least two options.`, where);
    if (q.choices?.some((c) => !c.label.trim())) warn(`${label} has an option without a label.`, where);
    const columnPerOption = q.type === 'multi_choice' || q.type === 'rank' || q.type === 'constant_sum';
    if (!columnPerOption && q.choices && new Set(q.choices.map((c) => c.code)).size !== q.choices.length)
      warn(`${label} has options that share a code, so they can’t be told apart in exported data.`, where);
    if ((q.choices?.filter((c) => c.other).length ?? 0) > 1) err(`${label} has more than one “Other” text box; keep one.`, where);
    if (q.type === 'consent' && q.choices?.length !== 2) err(`${label}: a consent question needs exactly two options (agree first, decline second).`, where);
    if (q.type === 'matrix') {
      if (!q.rows?.length) err(`${label} needs at least one statement.`, where);
      if ((q.columns?.length ?? 0) < 2) err(`${label} needs at least two scale points.`, where);
      if (q.rows && new Set(q.rows.map((r) => r.code)).size !== q.rows.length) err(`${label} has statements with the same code, so their export columns would collide.`, where);
      if (q.columns && new Set(q.columns.map((r) => r.code)).size !== q.columns.length) err(`${label} has scale points with the same code, so they can’t be told apart in exported data.`, where);
    }
    if (columnPerOption && q.choices && new Set(q.choices.map((c) => c.code)).size !== q.choices.length)
      err(`${label} has options with the same code, so their export columns would collide.`, where);
    if ((q.type === 'rating_scale' || q.type === 'slider') && q.scale && q.scale.min >= q.scale.max) err(`${label}: the lowest value must be below the highest.`, where);
    if (q.type === 'slider' && q.scale && (q.scale.step ?? 1) <= 0) err(`${label}: the step must be above zero.`, where);
    if (q.type === 'rating_scale' && q.scale && q.scale.max - q.scale.min > 10) warn(`${label} has more than 11 points; consider a slider.`, where);
    if (q.type === 'video') {
      const src = q.video?.src?.trim();
      const link = parseVideoLink(src);
      if (!src) err(`${label} has no video yet. Add a video link.`, where);
      else if (!link) err(`${label}: the video link should start with https:// and end in .mp4, .webm or .mov, or be a video folder link (…/video.json).`, where);
      else if (/^http:/i.test(src)) err(`${label}: the video link points to this computer (localhost), so respondents can’t load it.`, where);
      else if (link.kind === 'file' && (q.video?.view === 'wrap' || q.video?.delivery === 'headset') && typeof window !== 'undefined' && new URL(link.url).origin !== window.location.origin)
        warn(
          `${label} plays a video from another website ${q.video?.delivery === 'headset' ? 'in VR headsets' : 'as a magic window'}. That only works if the site allows it (CORS); check it in the preview.`,
          where,
        );
    }
    const v = q.validation;
    if (q.type === 'short_text' && v?.format === 'regex') {
      if (!v.pattern) err(`${label} checks a pattern but none is set.`, where);
      else {
        try {
          new RegExp(v.pattern);
        } catch {
          err(`${label}: the pattern “${v.pattern}” isn’t a valid regular expression.`, where);
        }
      }
    }
    if (v?.min != null && v?.max != null && v.min > v.max) err(`${label}: the minimum is above the maximum.`, where);
    if (v?.minSelected && v?.maxSelected && v.minSelected > v.maxSelected) err(`${label}: the minimum number of selections is above the maximum.`, where);
    checkLogic(q.displayLogic, `${label} (display logic)`, where, (srcId) => {
      if ((position.get(srcId) ?? -1) > (position.get(q.id) ?? 0)) return 'later';
      if (srcId === q.id) return 'self';
      return null;
    });
  }

  // Blocks
  for (const b of s.blocks) {
    const where = { blockId: b.id };
    if (!b.questions.some((q) => q.type !== 'page_break')) warn(`Block “${b.title}” is empty.`, where);
    const consent = b.questions.find((q) => q.type === 'consent');
    if (consent && b.pageMode === 'single') {
      // Consent's page: the questions between the page breaks around it (shuffling can bring in any of the block's).
      const at = b.questions.indexOf(consent);
      let from = at;
      while (from > 0 && b.questions[from - 1].type !== 'page_break') from--;
      let to = at;
      while (to < b.questions.length - 1 && b.questions[to + 1].type !== 'page_break') to++;
      const page = b.randomizeQuestions ? b.questions : b.questions.slice(from, to + 1);
      if (page.some((q) => q !== consent && TYPE_INFO[q.type].answerable))
        warn(`Block “${b.title}” asks for consent on the same page as other questions. Put consent in its own block (or after a page break) so people see the questions only after agreeing.`, where);
    }
    if (b.randomizeQuestions) {
      const inBlock = new Set(b.questions.map((q) => q.id));
      if (b.questions.some((q) => q.displayLogic?.conditions.some((c) => inBlock.has(c.source))))
        warn(`Block “${b.title}” shuffles its questions, but some of them depend on each other. A follow-up can land before its source question; move it to the next block.`, where);
    }
    const firstPos = b.questions.length ? (position.get(b.questions[0].id) ?? 0) : Number.MAX_SAFE_INTEGER;
    checkLogic(b.displayLogic, `Block “${b.title}” (display logic)`, where, (srcId) => ((position.get(srcId) ?? 0) >= firstPos ? 'later' : null));
    b.branches.forEach((br, i) => {
      const name = `Block “${b.title}”, skip rule ${i + 1}`;
      checkLogic(br.logic, name, where, (srcId) => (blockPos.get(blockOf.get(srcId) ?? '') ?? 0) > (blockPos.get(b.id) ?? 0) ? 'later' : null);
      if (br.target !== 'end') {
        if (!blockPos.has(br.target)) err(`${name} goes to a block that no longer exists.`, where);
        else if (blockPos.get(br.target)! <= blockPos.get(b.id)!) warn(`${name} jumps backwards; skip logic only jumps forward, so this rule is ignored.`, where);
        else {
          const to = placeOf(s, br.target);
          const from = placeOf(s, b.id);
          const title = s.blocks.find((x) => x.id === br.target)?.title ?? '';
          if (to && to.randomizer !== from?.randomizer && to.index > 0)
            warn(`${name} jumps to “${title}”, inside randomizer “${to.randomizer.variable}”. Respondents go to the start of the randomizer and see their whole branch.`, where);
          if (to && from && to.randomizer === from.randomizer && to.arm !== from.arm)
            warn(`${name} jumps to “${title}” in another branch of randomizer “${to.randomizer.variable}”; respondents who didn’t get that branch ignore it.`, where);
        }
      }
      if (br.endRedirect && !/^https?:\/\//i.test(br.endRedirect.trim())) warn(`${name}: the redirect should start with https://.`, where);
    });
  }

  // Randomizers
  const owned = new Map<string, string>();
  for (const r of s.randomizers) {
    const arms = r.arms ?? [];
    const labels = arms.map((a) => a.label.trim());
    if (arms.length < 2) warn(`Randomizer “${r.variable}” has fewer than two branches, so nothing is randomized.`);
    if (labels.some((l) => !l)) err(`Randomizer “${r.variable}” has a branch without a name. The name is what your data records for that group.`);
    if (new Set(labels.map((l) => l.toLowerCase())).size !== labels.length) err(`Randomizer “${r.variable}” has branches with the same name, so your data can’t tell those groups apart.`);
    if (labels.some((l) => l.includes('|'))) err(`Randomizer “${r.variable}”: branch names can’t contain “|”.`);
    for (const a of arms) if (!a.blockIds.length) warn(`Randomizer “${r.variable}”: branch “${a.label}” has no blocks, so people who get it see nothing there.`);
    if (r.present > arms.length) warn(`Randomizer “${r.variable}” gives ${r.present} branches but only has ${arms.length}.`);
    for (const id of arms.flatMap((a) => a.blockIds).filter((x) => blockPos.has(x))) {
      const b = s.blocks.find((x) => x.id === id)!;
      if (b.displayLogic?.conditions.length)
        warn(`Block “${b.title}” is in randomizer “${r.variable}” and also has display logic, so some people may be assigned to it without seeing it.`, { blockId: id });
      if (owned.has(id)) err(`A block is in two randomizers (“${owned.get(id)}” and “${r.variable}”).`, { blockId: id });
      owned.set(id, r.variable);
    }
  }

  if (s.settings.redirectUrl && !/^https?:\/\//i.test(s.settings.redirectUrl.trim())) warn('The redirect link in Settings should start with https://.');

  // A completion code in the survey can be read by anyone who opens it, and used to get paid
  // without taking part. Kept under Share → Prolific, it's only given out after a response is stored.
  for (const v of visibleCompletionCodes(s))
    warn(`${v.where} contains a Prolific completion code that anyone can read in the survey. Move it to Share → Prolific, which only gives it out after a response is saved.`);

  // Export columns generated from names and codes (Q3_1, Q3_other, time_Block) must not collide.
  const cols = buildColumns(s, { values: 'codes', includePreview: true, includeTimings: true }, false);
  const seenCols = new Map<string, number>();
  for (const c of cols) seenCols.set(c.name.toLowerCase(), (seenCols.get(c.name.toLowerCase()) ?? 0) + 1);
  const clashes = [...new Set(cols.filter((c) => seenCols.get(c.name.toLowerCase())! > 1).map((c) => c.name))];
  if (clashes.length) err(`These export columns would clash: ${clashes.join(', ')}. Rename a question, option code or block.`);
  const long = cols.filter((c) => c.name.length > 32).map((c) => c.name);
  if (long.length) warn(`Some export column names are longer than 32 characters (Stata’s limit): ${long.slice(0, 5).join(', ')}.`);

  return issues;

  function checkLogic(logic: Logic | null | undefined, name: string, where: Partial<Issue>, order: (srcId: string) => 'later' | 'self' | null) {
    for (const c of logic?.conditions ?? []) {
      if (c.source.startsWith('param:')) {
        const n = c.source.slice(6);
        const randomizer = s.randomizers.find((r) => r.variable === n);
        const known = s.urlParams.some((p) => p.name === n) || !!randomizer;
        if (!known) err(`${name} uses “${n}”, which is no longer a URL parameter or randomizer.`, where);
        if (randomizer && ['is', 'is_not', 'includes', 'excludes'].includes(c.operator) && !randomizer.arms.some((a) => a.label === c.value))
          err(`${name} checks a branch of “${n}” that no longer exists. Pick the branch again.`, where);
        continue;
      }
      const src = questions.find((x) => x.id === c.source);
      if (!src) {
        err(`${name} refers to a question that was deleted.`, where);
        continue;
      }
      const o = order(src.id);
      if (o === 'self') err(`${name} refers to the question itself.`, where);
      if (o === 'later') warn(`${name} depends on ${src.variable || 'a question'}, which comes later. It can only work once that question has been answered.`, where);
      if (needsValue(c.operator) && (c.value === undefined || c.value === '')) err(`${name} has a condition without a value.`, where);
      if (src.type === 'matrix' && !c.rowId) err(`${name}: choose which statement of ${src.variable} the condition checks.`, where);
      if (src.type === 'matrix' && c.rowId && !src.rows?.some((r) => r.id === c.rowId)) err(`${name} checks a statement of ${src.variable} that no longer exists.`, where);
      const byOption = ['is', 'is_not', 'includes', 'excludes'].includes(c.operator);
      const options = src.type === 'matrix' ? src.columns : ['single_choice', 'multi_choice', 'dropdown', 'consent'].includes(src.type) ? src.choices : undefined;
      if (byOption && options && c.value !== undefined && !options.some((o) => o.id === c.value))
        err(`${name} checks an option of ${src.variable} that no longer exists. Pick the option again.`, where);
    }
  }
}

export function needsValue(op: string): boolean {
  return op !== 'answered' && op !== 'not_answered';
}

export function questionLabel(q: Question): string {
  const text = q.title.replace(/\{\{[^}]*\}\}/g, '…').replace(/[*_[\]]/g, '').replace(/\s+/g, ' ').trim();
  return text.length > 60 ? `${text.slice(0, 57)}…` : text || 'Untitled';
}
