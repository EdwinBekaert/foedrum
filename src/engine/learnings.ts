// The `learnings` input of a brewer that proposes what the Brewery learns: the batches of the store
// since its last answered list, within a budget of characters, as the engine counts them and the
// model text they quoted, built from the fold with no model. Every value a model wrote stays on its
// own line, so none can forge a line of ours.

import type { HouseYeastRule } from '../schemas/house-yeast.ts';
import type { Proposed } from '../schemas/learning-list.ts';
import { BREWERY, type LessonSource } from '../schemas/lesson.ts';
import { dispositionsOf, placeOf } from '../schemas/out-doc.ts';
import type { Attempt, Batch, State, Taught } from './fold.ts';
import { type LessonFacts, lessonName, lessonsOf, namedIn } from './learning-list.ts';
import { ranIn } from './ran-in.ts';
import { receiptParts } from './receipt.ts';
import { oneLine } from './stuck-text.ts';
import { sameRepo } from './task-tree.ts';
import { actorOf, decider } from './typed-by.ts';

/**
 * A house-yeast rule the base already holds: its layer (`brewery`, or a repository's `owner/name`),
 * its frontmatter and its text.
 */
export interface BaseRule {
  layer: string;
  rule: HouseYeastRule;
  body: string;
}

/** A repository whose rules could not be read, and why. */
export interface UnreadLayer {
  layer: string;
  why: string;
}

/** The text a brewer reads as its `learnings` input. */
export interface LearningsInput {
  text: string;
}

/** The most characters the text of a `learnings` input may hold, its note of the lines left out included. */
export const LEARNINGS_BUDGET = 200_000;

/** `items` joined by commas, or `none` for no item. */
const listOrNone = (items: readonly (string | number)[]): string =>
  items.length === 0 ? 'none' : items.join(', ');

/**
 * The layer of rule `id` that an attempt in `repo` was held to: the repository's own over the
 * Brewery's. Every layer that holds it, when neither does.
 */
const layerOf = (rules: readonly BaseRule[], id: string, repo: string): string => {
  const holding = rules.flatMap(({ layer, rule }) => (rule.id === id ? [layer] : []));
  return (
    holding.find((layer) => sameRepo(layer, repo)) ??
    holding.find((layer) => layer === BREWERY) ??
    holding.join(' or ')
  );
};

/**
 * The lines of what an attempt of `batch` took and handed over, by step and then attempt number, and
 * of each finding it dismissed whose `why` names a rule among `rules`, with the layer of each. A
 * prove attempt has none: what it hands over proves a rule and teaches no later list.
 * Only the attempts that finished after `since` and by `until` (ms since the epoch) have one.
 */
const attemptLines = (
  batch: Batch,
  since: number,
  until: number,
  rules: readonly BaseRule[],
): string[] => {
  const ruleIds = [...new Set(rules.map(({ rule }) => rule.id))];
  return [...batch.steps.values()].flatMap((step) => {
    const { id: stepId, attempts } = step;
    // A session resumed after a turn overrun hands over the same line again: it counts once.
    const seen = new Set<string>();
    return [...attempts.values()]
      .sort((a, b) => a.attempt - b.attempt)
      .flatMap((attempt) => {
        if (attempt.phase !== 'finished' || attempt.proof !== undefined) return [];
        const finished = Date.parse(attempt.finishedAt);
        if (finished <= since || finished > until) return [];
        const place = `${batch.id} ${stepId}#${attempt.attempt}`;
        const { receipt, usage, houseYeast } = attempt;
        const lines = (attempt.handover ?? []).filter((line) => !seen.has(line));
        for (const line of lines) seen.add(line);
        return [
          ...(receipt === undefined
            ? []
            : [`${place}: ${receiptParts(receipt, usage).join(', ')}`]),
          ...(houseYeast === undefined
            ? []
            : [
                `${place} house-yeast: selected ${listOrNone(houseYeast.selected)}; cut ${listOrNone(houseYeast.cut)}`,
              ]),
          ...lines.map((line) => `${place} handover: ${oneLine(line)}`),
          ...(attempt.outcome.kind === 'succeeded'
            ? dispositionsOf(attempt.outcome.output)
            : []
          ).flatMap((each) => {
            if (each.disposition !== 'dismissed') return [];
            const named = namedIn(each.why, ruleIds).map(
              (id) => `${id} of ${layerOf(rules, id, ranIn(step, attempt)?.worktree.repo ?? '')}`,
            );
            return named.length === 0
              ? []
              : [`${place} dismissed a finding on rule ${named.join(', ')}: ${oneLine(each.why)}`];
          }),
        ];
      });
  });
};

/** The lines of one sign or list an answer or command left on `batch`. */
const taughtLines = (batchId: string, taught: Taught): string[] => {
  switch (taught.kind) {
    case 'not-suggested': {
      const asked = taught.questions.map(({ q }) => `"${oneLine(q)}"`).join(', ');
      const offered = taught.questions.flatMap(({ options }) => options.map(oneLine));
      const { who, word } = actorOf(taught.via);
      return [
        `${batchId} sign: step ${taught.stepId} asked ${asked}, offering ${offered.join(', ')}; ${who} chose ${taught.recipe}${word}, not the suggested ${taught.suggested}`,
      ];
    }
    case 'recipe-command': {
      const { who, word } = actorOf(taught.via);
      return [
        `${batchId} sign: ${who} changed the recipe ${taught.was} to ${taught.recipe} with the recipe command${word}`,
      ];
    }
    case 'rounds-out': {
      const open = taught.open.map(({ severity, why }) => `${severity}: ${oneLine(why)}`);
      return [
        `${batchId} sign: step ${taught.stepId} ran out of rounds with findings open: ${open.join('; ')}`,
      ];
    }
    case 'list': {
      const place = `${batchId} list ${taught.stepId}`;
      return [
        ...taught.proposals.map((proposal) => `${place}: ${oneLine(proposal)}`),
        `${place} accepted: ${listOrNone(taught.accepted)}`,
      ];
    }
  }
};

/** The lessons of each of `batches`, each with its batch's id. */
const allLessons = (batches: readonly Batch[]) =>
  batches.flatMap((batch) => lessonsOf(batch).map((each) => ({ ...each, batch: batch.id })));

/**
 * The lines of the lessons a person gave after `since` and by `until` (ms since the epoch), the
 * newest last.
 */
const lessonLines = (batches: readonly Batch[], since: number, until: number): string[] =>
  allLessons(batches)
    .flatMap(({ batch, lesson, said, problem }) => {
      const at = Date.parse(said.at);
      if (at <= since || at > until) return [];
      const place = placeOf({ file: problem.path, line: problem.line });
      const reason = said.why === undefined ? '' : `; reason: ${oneLine(said.why)}`;
      const line = `${lessonName({ batch, lesson })}: said by a person (${decider(said.by, said.via)}): always ${said.outcome}: ${oneLine(place)}: ${oneLine(problem.what)}${reason}`;
      return [{ at, line }];
    })
    .sort((a, b) => a.at - b.at)
    .map(({ line }) => line);

/**
 * `proposals` with the sources `state` records only: a source counts when its batch ran that
 * attempt of that step, so a model cannot cite what never ran, and the attempt is no
 * prove attempt; or when its batch holds that lesson.
 */
export const recordedSources = (state: State, proposals: readonly Proposed[]): Proposed[] =>
  proposals.map((proposal) =>
    'sources' in proposal
      ? {
          ...proposal,
          sources: proposal.sources.filter((source) => {
            const batch = state.batches.get(source.batch);
            if (batch === undefined) return false;
            if ('lesson' in source) return source.lesson <= lessonsOf(batch).length;
            const ran = batch.steps.get(source.step)?.attempts.get(source.attempt);
            return ran !== undefined && ran.proof === undefined;
          }),
        }
      : proposal,
  );

/** Whether `taught` is a sign of a wrong recipe: a list only records what a person answered. */
export const isSign = (taught: Taught): taught is Exclude<Taught, { kind: 'list' }> => {
  switch (taught.kind) {
    case 'not-suggested':
    case 'recipe-command':
    case 'rounds-out':
      return true;
    case 'list':
      return false;
  }
};

/**
 * What `state` records for the check of a list's proposals: its batches in the store's
 * order, those with a sign on them, and each proposal an answered list offered and left out,
 * without the lessons it cites that a person said anew since that list's Cropper started: the
 * list never read what they say now.
 */
export const lessonFactsOf = (state: State): LessonFacts => {
  const batches = [...state.batches.values()];
  const words = allLessons(batches);
  const saidSince = (source: LessonSource, read: number): boolean =>
    'lesson' in source &&
    words.some(
      ({ batch, lesson, said }) =>
        batch === source.batch && lesson === source.lesson && Date.parse(said.at) > read,
    );
  return {
    batches: batches.map(({ id, taught }) => ({
      id,
      signed: (taught ?? []).some(isSign),
    })),
    rejected: batches.flatMap((batch) =>
      (batch.taught ?? []).flatMap((each) => {
        if (isSign(each)) return [];
        const asked = askingAttempt(batch, each.stepId);
        const read = asked === undefined ? Number.POSITIVE_INFINITY : Date.parse(asked.startedAt);
        return each.lessons
          .filter((_, at) => !each.accepted.includes(at + 1))
          .map((lesson) => ({
            id: lesson.id,
            batch: batch.id,
            answeredAt: each.answeredAt,
            sources: ('sources' in lesson ? lesson.sources : []).filter(
              (source) => !saidSince(source, read),
            ),
          }));
      }),
    ),
  };
};

/** Where the list answered last cuts: its batch's place in the store, and when its Cropper started (ms). */
interface Cut {
  from: number;
  read: number;
}

/** The first attempt of `stepId` in `batch` that finished: the one that asked a list's question. */
const askingAttempt = (
  batch: Batch,
  stepId: string,
): Extract<Attempt, { phase: 'finished' }> | undefined =>
  [...batch.steps.values()]
    .filter(({ id }) => id === stepId)
    .flatMap(({ attempts }) => [...attempts.values()])
    .flatMap((attempt) => (attempt.phase === 'finished' ? [attempt] : []))
    .sort((a, b) => a.attempt - b.attempt)[0];

/**
 * The cut at the list answered last (by `answeredAt`, the earlier batch on a tie): an earlier list's
 * proposals were made from what came before its Cropper started. Only a list whose Cropper finished
 * asking by `until` counts, since a later one did not exist then; none while no list was answered.
 */
const lastAnswered = (batches: readonly Batch[], until: number): Cut | undefined => {
  let cut: Cut | undefined;
  let latest = -1;
  batches.forEach((batch, at) => {
    for (const each of batch.taught ?? []) {
      if (each.kind !== 'list' || each.answeredAt <= latest) continue;
      const asked = askingAttempt(batch, each.stepId);
      if (asked === undefined || Date.parse(asked.finishedAt) > until) continue;
      latest = each.answeredAt;
      cut = { from: at, read: Date.parse(asked.startedAt) };
    }
  });
  return cut;
};

/** The line that says how many older lines the budget left out. */
const omittedNote = (count: number): string =>
  `Lines left out to fit this input, all older than those below: ${count}.`;

/**
 * The rules under a line for each layer, then a line for each layer left unread, so a curation never
 * takes an unread layer for one without rules.
 */
const ruleLines = (rules: readonly BaseRule[], unread: readonly UnreadLayer[]): string[] => {
  const lines = [...new Set(rules.map(({ layer }) => layer))].flatMap((layer) => [
    `Layer ${layer}:`,
    ...rules
      .filter((each) => each.layer === layer)
      .map(({ rule, body }) => {
        const { doNotApplyWhen: except } = rule;
        const exception =
          except === undefined
            ? ''
            : ` Do not apply when: ${oneLine(except.when)} (case: ${oneLine(except.case)})`;
        return `- ${rule.id}: ${oneLine(body)}${exception}`;
      }),
  ]);
  const left = unread.map(({ layer, why }) => `Rules of ${layer} are left out: ${oneLine(why)}`);
  return lines.length + left.length === 0
    ? []
    : ['', 'Rules the base already holds:', ...lines, ...left];
};

/**
 * The learnings of `state` since its last answered list, with the rules `rulesAtBase` the base
 * already holds and the layers `unread`: the batches from the list's own, and of an earlier batch
 * the attempts that finished after the list's Cropper started. The attempts' lines are those of the
 * attempts that finished by `until` (ms since the epoch), all of them without it, and a list whose
 * Cropper finished asking after `until` cuts nothing. The signs and lists a person left count as
 * `state` holds them. The text holds at most `budget` characters: the newest lines that fit, after a
 * line that counts the older ones left out; the rules and the header stay.
 */
export const learningsInput = (
  state: State,
  rulesAtBase: readonly BaseRule[],
  until = Number.POSITIVE_INFINITY,
  budget = LEARNINGS_BUDGET,
  unread: readonly UnreadLayer[] = [],
): LearningsInput => {
  const batches = [...state.batches.values()];
  const cut = lastAnswered(batches, until);
  // A batch before the list's keeps the lines it handed over after that list's Cropper started.
  const lines = batches.flatMap((batch, at) =>
    cut === undefined || at >= cut.from
      ? [
          ...attemptLines(batch, Number.NEGATIVE_INFINITY, until, rulesAtBase),
          ...(batch.taught ?? []).flatMap((taught) => taughtLines(batch.id, taught)),
        ]
      : attemptLines(batch, cut.read, until, rulesAtBase),
  );
  // Last, so the budget leaves a person's lessons out after everything else.
  lines.push(...lessonLines(batches, cut?.read ?? Number.NEGATIVE_INFINITY, until));
  const head = [
    'What the batches of the store handed over, took and were taught. Each line starts with its batch; a line of an attempt names its step and attempt as step#attempt.',
    ...ruleLines(rulesAtBase, unread),
    '',
  ];
  const whole = [...head, ...lines].join('\n');
  if (whole.length <= budget) return { text: whole };
  // Room for the newest lines, each with its line break, after the head and the longest note.
  let room = budget - head.join('\n').length - 1 - omittedNote(lines.length).length - 1;
  let first = lines.length;
  for (const line of [...lines].reverse()) {
    room -= line.length + 1;
    if (room < 0) break;
    first -= 1;
  }
  return { text: [...head, omittedNote(first), ...lines.slice(first)].join('\n') };
};
