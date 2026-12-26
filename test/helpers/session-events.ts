// The events of a step's attempts, for tests of which session an attempt resumes and what it is told
// when it starts a new one: a batch `b1` whose step `plan` ran in worktrees of
// its own, one session each.

import assert from 'node:assert/strict';
import { type Batch, fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import { eventBuilders } from './events.ts';

export const deadlineAt = '2026-10-22T13:00:00.000Z';
export const claude = { version: '2.1.301', model: 'claude-sonnet-5-5' };
export const id = (n: number) => `0f8fad5b-d9cb-469f-a165-70867728950${n}`;
export const plan = (attempt: number) => ({ batchId: 'b1', stepId: 'plan', attempt });
export const worktree = (attempt: number) => ({
  repo: 'acme/app',
  path: `work/b1/plan/${attempt}`,
  branch: `foedrum/b1/plan/${attempt}`,
  commit: 'c'.repeat(40),
});
export const crashed: Extract<StepOutcome, { kind: 'failed' }> = {
  kind: 'failed',
  retryable: true,
  reason: 'crashed',
};
const ordered = eventBuilders['batch.ordered']({ order: { issue: 1 }, routeBy: deadlineAt });

/** Attempt `n` of plan, started fresh in a worktree of its own with session `id(n)`, finished. */
export const fresh = (n: number, outcome: StepOutcome = crashed, retry = n > 1): Event[] => [
  eventBuilders['step.scheduled']({ ...plan(n), deadlineAt, ...(retry ? { retry: true } : {}) }),
  eventBuilders['step.started']({
    ...plan(n),
    session: { id: id(n), agent: 'claude_sub', worktree: worktree(n).path },
    worktree: worktree(n),
  }),
  eventBuilders['step.finished']({ ...plan(n), outcome, program: claude }),
];
export const scheduled = (n: number, retry = true): Event =>
  eventBuilders['step.scheduled']({
    ...plan(n),
    deadlineAt,
    ...(retry ? { retry: true } : {}),
  });
export const batchOf = (events: Event[]): Batch => {
  const batch = fold([ordered, ...events]).batches.get('b1');
  assert.ok(batch !== undefined);
  return batch;
};
