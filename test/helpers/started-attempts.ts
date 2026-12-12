// The events of an attempt that started in a worktree at a commit and ended with a tip recorded, and
// of a person's rewind that put a repository at a commit, for tests of the commits a step made.

import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from './events.ts';
import { deadlineAt } from './rewind-events.ts';

const at = '2026-10-15T12:00:00.000Z';

/** Attempt `attempt` of step `stepId` of batch 12-1, started in acme/api at `from`, succeeded with `tip` recorded. */
export const succeededAt = (
  stepId: string,
  attempt: number,
  from: string,
  tip: string,
): Event[] => {
  const ids = { batchId: '12-1', stepId, attempt };
  return [
    eventBuilders['step.scheduled']({ ...ids, deadlineAt }),
    eventBuilders['step.started']({
      at,
      ...ids,
      worktree: {
        repo: 'acme/api',
        path: `/work/acme.api/attempts/12-1/${stepId}/${attempt}`,
        branch: `foedrum/12-1/${stepId}/${attempt}`,
        commit: from,
      },
    }),
    eventBuilders['step.finished']({
      at,
      ...ids,
      outcome: { kind: 'succeeded', output: null },
      tip,
    }),
  ];
};

/** A person's rewind of batch 12-1 to `toStepId` that put acme/api at `commit`. */
export const rewoundAt = (toStepId: string, commit: string): Event =>
  eventBuilders['batch.rewound']({
    batchId: '12-1',
    toStepId,
    by: 'maintainer',
    via: 'terminal',
    shas: { 'acme/api': commit },
  });
