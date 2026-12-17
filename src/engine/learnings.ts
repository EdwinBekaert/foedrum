// The `learnings` input of a brewer that proposes what the Brewery learns: the batches of the store
// since its last answered list, within a budget of characters, as the engine counts them and the
// model text they quoted, built from the fold with no model (ADR 1925). Every value a model wrote
// stays on its own line, so none can forge a line of ours.

import type { HouseYeastRule } from '../schemas/house-yeast.ts';
import type { Proposed } from '../schemas/learning-list.ts';
import type { Batch, State, Taught } from './fold.ts';
import type { LessonFacts } from './learning-list.ts';
import { receiptParts } from './receipt.ts';
import { oneLine } from './stuck-text.ts';

/** A house-yeast rule the base already holds: its frontmatter and its text. */
export interface BaseRule {
  rule: HouseYeastRule;
  body: string;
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
 * The lines of what an attempt of `batch` took and handed over, by step and then attempt number. A
 * prove attempt has none: what it hands over proves a rule and teaches no later list (ADR 1192e).
 * Only the attempts that finished by `until` (ms since the epoch) have one.
 */
const attemptLines = (batch: Batch, until: number): string[] =>
  [...batch.steps.values()].flatMap(({ id: stepId, attempts }) => {
    // A session resumed after a turn overrun hands over the same line again: it counts once.
    const seen = new Set<string>();
    return [...attempts.values()]
      .sort((a, b) => a.attempt - b.attempt)
      .flatMap((attempt) => {
        if (
          attempt.phase !== 'finished' ||
          attempt.proof !== undefined ||
          Date.parse(attempt.finishedAt) > until
        ) {
          return [];
        }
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
        ];
      });
  });

/** The lines of one sign or list a person's answer or command left on `batch`. */
const taughtLines = (batchId: string, taught: Taught): string[] => {
  switch (taught.kind) {
    case 'not-suggested': {
      const asked = taught.questions.map(({ q }) => `"${oneLine(q)}"`).join(', ');
      const offered = taught.questions.flatMap(({ options }) => options.map(oneLine));
      return [
        `${batchId} sign: step ${taught.stepId} asked ${asked}, offering ${offered.join(', ')}; a person chose ${taught.recipe}, not the suggested ${taught.suggested}`,
      ];
    }
    case 'recipe-command':
      return [
        `${batchId} sign: a person changed the recipe ${taught.was} to ${taught.recipe} with the recipe command`,
      ];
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

/**
 * `proposals` with the sources `state` records only: a source counts when its batch ran that
 * attempt of that step, so a model cannot cite what never ran (ADR 0908e), and the attempt is no
 * prove attempt (ADR 1192e).
 */
export const recordedSources = (state: State, proposals: readonly Proposed[]): Proposed[] =>
  proposals.map((proposal) =>
    'sources' in proposal
      ? {
          ...proposal,
          sources: proposal.sources.filter(({ batch, step, attempt }) => {
            const ran = state.batches.get(batch)?.steps.get(step)?.attempts.get(attempt);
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
 * What `state` records for the check of a list's proposals (ADR 0908e): its batches in the store's
 * order, those with a sign on them, and each proposal an answered list offered and left out.
 */
export const lessonFactsOf = (state: State): LessonFacts => {
  const batches = [...state.batches.values()];
  return {
    batches: batches.map(({ id, taught }) => ({
      id,
      signed: (taught ?? []).some(isSign),
    })),
    rejected: batches.flatMap(({ id: batch, taught }) =>
      (taught ?? []).flatMap((each) =>
        isSign(each)
          ? []
          : each.lessons
              .filter((_, at) => !each.accepted.includes(at + 1))
              .map((lesson) => ({
                id: lesson.id,
                batch,
                answeredAt: each.answeredAt,
                sources: 'sources' in lesson ? lesson.sources : [],
              })),
      ),
    ),
  };
};

/**
 * The batches a Cropper reads: from the batch that holds the list answered last (by `answeredAt`),
 * since an earlier list's proposals were made from what came before it; all of them while no list
 * was answered.
 */
const sinceLastAnswered = (batches: readonly Batch[]): Batch[] => {
  let from = 0;
  let latest = -1;
  batches.forEach(({ taught }, at) => {
    for (const each of taught ?? []) {
      if (each.kind === 'list' && each.answeredAt > latest) {
        latest = each.answeredAt;
        from = at;
      }
    }
  });
  return batches.slice(from);
};

/** The line that says how many older lines the budget left out. */
const omittedNote = (count: number): string =>
  `Lines left out to fit this input, all older than those below: ${count}.`;

/**
 * The learnings of the batches of `state` since its last answered list, with the rules
 * `rulesAtBase` the base already holds; the attempts' lines are those of the attempts that finished
 * by `until` (ms since the epoch), all of them without it. The signs and lists a person left count
 * as `state` holds them (ADR 1797a). The text holds at most `budget` characters: the newest lines
 * that fit, after a line that counts the older ones left out; the rules and the header stay.
 */
export const learningsInput = (
  state: State,
  rulesAtBase: readonly BaseRule[],
  until = Number.POSITIVE_INFINITY,
  budget = LEARNINGS_BUDGET,
): LearningsInput => {
  const rules = rulesAtBase.map(({ rule, body }) => `- ${rule.id}: ${oneLine(body)}`);
  const lines = sinceLastAnswered([...state.batches.values()]).flatMap((batch) => [
    ...attemptLines(batch, until),
    ...(batch.taught ?? []).flatMap((taught) => taughtLines(batch.id, taught)),
  ]);
  const head = [
    'What the batches of the store handed over, took and were taught. Each line starts with its batch; a line of an attempt names its step and attempt as step#attempt.',
    ...(rules.length === 0 ? [] : ['', 'Rules the base already holds:', ...rules]),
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
