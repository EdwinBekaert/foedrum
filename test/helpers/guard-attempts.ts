// The events of batch 12-1 for tests of the testsUnchanged guard: its Gauger finished at a tip, and
// an attempt that started in a worktree.

import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from './events.ts';

const deadlineAt = '2026-10-18T12:30:00.000Z';

/** Batch 12-1, ordered and under the recipe nip. */
export const orderedBatch: Event[] = [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'nip', reason: 'l' }),
];

/** Attempt `attempt` of step `stepId`, scheduled and started in `path` of `repo` at `commit`. */
export const startedIn = (
  stepId: string,
  path: string,
  commit: string,
  { repo = 'acme/app', attempt = 1 }: { repo?: string; attempt?: number } = {},
): Event[] => {
  const ref = { batchId: '12-1', stepId, attempt };
  return [
    eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
    eventBuilders['step.started']({
      ...ref,
      worktree: { repo, path, branch: `foedrum/12-1/${stepId}/${attempt}`, commit },
    }),
  ];
};

/** The Gauger's first attempt, succeeded, its tip recorded. */
export const gaugeFinishedAt = (tip: string): Event =>
  eventBuilders['step.finished']({
    batchId: '12-1',
    stepId: 'gauge',
    outcome: { kind: 'succeeded', output: null },
    tip,
  });
