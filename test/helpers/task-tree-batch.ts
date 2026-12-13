// A batch of finished attempts for tests that read where a new attempt starts, without a fold.

import type { Attempt, Batch, Step } from '../../src/engine/fold.ts';

const sha = 'd'.repeat(40);

/** Attempt `attempt` of `stepId` in acme/app, finished and succeeded unless `more` says else. */
export const finishedIn = (stepId: string, attempt: number, more: Partial<Attempt> = {}): Attempt =>
  ({
    phase: 'finished',
    finishedAt: '2026-10-15T12:00:00.000Z',
    startedAt: '2026-10-15T12:00:00.000Z',
    attempt,
    deadlineAt: '2026-11-08T12:00:00.000Z',
    worktree: {
      repo: 'acme/app',
      path: `work/${stepId}/${attempt}`,
      branch: `foedrum/b1/${stepId}/${attempt}`,
      commit: sha,
    },
    outcome: { kind: 'succeeded', output: null },
    ...more,
  }) as Attempt;

/** Attempt `attempt` of `stepId` that ended blocked on findings and recorded a tip. */
export const blockedIn = (stepId: string, attempt: number, more: Partial<Attempt> = {}): Attempt =>
  finishedIn(stepId, attempt, {
    outcome: { kind: 'failed', retryable: false, reason: 'blocked (findings): a test is wrong' },
    tip: 'e'.repeat(40),
    ...more,
  });

const stepOf = (id: string, attempts: readonly Attempt[]): Step => ({
  id,
  attempts: new Map(attempts.map((each) => [each.attempt, each])),
  inputs: [],
});

/**
 * Batch b1 whose path runs the given attempts in order, the task tree at implement#1 unless `more`
 * says else.
 */
export const taskTreeBatch = (
  ran: readonly (readonly [stepId: string, attempt: Attempt])[],
  more: Partial<Batch> = {},
): Batch => {
  const byStep = new Map<string, Attempt[]>();
  for (const [stepId, attempt] of ran) byStep.set(stepId, [...(byStep.get(stepId) ?? []), attempt]);
  return {
    id: 'b1',
    issue: 1,
    lane: { kind: 'brewing' },
    steps: new Map([...byStep].map(([id, attempts]) => [id, stepOf(id, attempts)])),
    rewinds: [],
    taskTree: { kind: 'attempt', stepId: 'implement', attempt: 1, repo: 'acme/app' },
    path: ran.map(([stepId, attempt]) => ({ stepId, attempt: attempt.attempt })),
    ...more,
  };
};
