// The events of one attempt of a step, for tests that fold a batch from events.

import { join } from 'node:path';
import type { Event, ScheduleRoute } from '../../src/schemas/events.ts';

const deadlineAt = '2026-10-22T13:00:00.000Z';

/**
 * The attempt of `stepId` scheduled (under `route`, when given), and started and finished
 * unless `finished` is false.
 */
export const attemptEvents = (
  stepId: string,
  number: number,
  route?: ScheduleRoute,
  finished = true,
  batchId = '12-1',
): Event[] => {
  const ref = { batchId, stepId, attempt: number };
  const worktree = {
    repo: 'acme/web',
    path: join('/work', `${stepId}-${number}`),
    branch: `foedrum/${batchId}/web`,
    commit: 'c'.repeat(40),
  };
  const scheduled: Event = {
    type: 'step.scheduled',
    ...ref,
    deadlineAt,
    ...(route === undefined ? {} : { route }),
  };
  if (!finished) return [scheduled];
  return [
    scheduled,
    { type: 'step.started', at: '2026-10-15T12:00:00.000Z', ...ref, worktree },
    {
      type: 'step.finished',
      at: '2026-10-15T12:00:00.000Z',
      ...ref,
      outcome: { kind: 'succeeded', output: null },
    },
  ];
};
