// The events of batch 12-1 for tests of the testsUnchanged guard: its Gauger finished at a tip, and
// an attempt that started in a worktree.

import type { Event } from '../../src/schemas/events.ts';

const deadlineAt = '2026-10-18T12:30:00.000Z';
const at = '2026-10-15T12:00:00.000Z';

/** Batch 12-1, ordered and under the recipe nip. */
export const orderedBatch: Event[] = [
  { type: 'batch.ordered', batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt },
  { type: 'batch.recipe_chosen', batchId: '12-1', recipe: 'nip', reason: 'l', source: 'label' },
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
    { type: 'step.scheduled', ...ref, deadlineAt },
    {
      type: 'step.started',
      at,
      ...ref,
      worktree: { repo, path, branch: `foedrum/12-1/${stepId}/${attempt}`, commit },
    },
  ];
};

/** The Gauger's first attempt, succeeded, its tip recorded. */
export const gaugeFinishedAt = (tip: string): Event => ({
  type: 'step.finished',
  at,
  batchId: '12-1',
  stepId: 'gauge',
  attempt: 1,
  outcome: { kind: 'succeeded', output: null },
  tip,
});
