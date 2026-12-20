// A store of finished attempts and the proposals that cite them, for the tests of what a learning
// list shows of its evidence: each run is one attempt that left handover lines.

import { fold, type State } from '../../src/engine/fold.ts';
import type { Event, Receipt } from '../../src/schemas/events.ts';
import type { LearningProposal } from '../../src/schemas/learning-list.ts';
import type { Lesson } from '../../src/schemas/lesson.ts';
import { eventBuilders, recipeChosenBy } from './events.ts';
import { WHY } from './rule-why.ts';

const at = '2026-10-15T12:00:00.000Z';

/**
 * One attempt `attempt` of `step` in `batch`, with the handover lines and the receipt it left. It
 * finished, unless `unfinished` says it started and never ended.
 */
export interface Run {
  batch: string;
  step?: string;
  attempt?: number;
  handover: string[];
  receipt?: Receipt;
  unfinished?: boolean;
}

/** The state of a store whose batches ran `runs`; a batch is ordered once, for issue `issue`. */
export const storeOf = (runs: readonly Run[]): State => {
  const batches = [...new Set(runs.map(({ batch }) => batch))];
  const events: Event[] = [
    ...batches.flatMap((batchId, n) => [
      eventBuilders['batch.ordered']({ batchId, order: { issue: n + 1 }, routeBy: at }),
      recipeChosenBy.label({ batchId, recipe: 'stout', reason: 'label' }),
    ]),
    ...runs.flatMap(({ batch, step = 'gauge', attempt = 1, handover, receipt, unfinished }) => {
      const ref = { batchId: batch, stepId: step, attempt };
      return [
        eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
        eventBuilders['step.started']({ ...ref, at }),
        ...(unfinished === true
          ? []
          : [
              eventBuilders['step.finished']({
                ...ref,
                at,
                handover,
                ...(receipt === undefined ? {} : { receipt }),
              }),
            ]),
      ];
    }),
  ];
  return fold(events);
};

/** The runs of batches `1-1` to `<count>-1`, each leaving the one line `line <n>` (or `line` for all). */
export const numberedRuns = (count: number, line?: string): Run[] =>
  Array.from({ length: count }, (_, n) => ({
    batch: `${n + 1}-1`,
    handover: [line ?? `line ${n + 1}`],
  }));

/** The source a proposal cites: attempt `attempt` of `step` in `batch`. */
export const cite = (batch: string, step = 'gauge', attempt = 1) => ({ batch, step, attempt });

/**
 * The id and the attempts each stored lesson cites: a curation keeps no sources, so it
 * cites none.
 */
export const citedBy = (lessons: readonly Lesson[] | undefined) =>
  lessons?.map((lesson) => ({
    id: lesson.id,
    sources: 'sources' in lesson ? lesson.sources : [],
  }));

/** The sources `1-1` to `<count>-1`, which `numberedRuns` records. */
export const numberedSources = (count: number): LearningProposal['sources'] =>
  Array.from({ length: count }, (_, n) => cite(`${n + 1}-1`));

/**
 * What a rule names beyond its text: the repository it is written to, the scope it holds
 * in, its kind and why it exists, and how an option of a list shows the first two, in parentheses,
 * and then the last.
 */
export const RULE_PLACE = {
  repo: 'brewery',
  scope: { globs: ['src/engine/**'] },
  ruleKind: 'semantic',
  ...WHY,
} as const;
export const RULE_PLACE_SHOWN = 'brewery: globs src/engine/**';
export const WHY_SHOWN = `because: ${WHY.because}`;

/**
 * A rule of the Brewery, in `src/engine/**`, that cites `sources`; with `kind: 'guidance'` in `more`,
 * a guidance change to the `chooseWhen` line of recipe `stout`, whose scope is one line of text. The
 * engine's proposal type has no such fields until the change adds them, so it is built untyped.
 */
export const proposalOf = (
  id: string,
  text: string,
  sources: LearningProposal['sources'],
  more: Record<string, unknown> = {},
): LearningProposal =>
  (more.kind === 'guidance'
    ? { id, text, scope: 'recipes', recipe: 'stout', field: 'chooseWhen', sources, ...more }
    : {
        id,
        kind: 'rule',
        text,
        ...RULE_PLACE,
        recipe: 'stout',
        sources,
        ...more,
      }) as unknown as LearningProposal;
