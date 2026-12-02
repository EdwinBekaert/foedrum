// The events of one attempt of the `plan` step that was scheduled along a route, started and
// finished, with no push after it (#1323): a round whose action did not run, or has not yet.

import type { Event, ScheduleRoute } from '../../src/schemas/events.ts';

const at = '2026-10-15T12:00:00.000Z';
const deadlineAt = '2026-10-15T13:00:00.000Z';

/** Attempt `attempt` of `plan` along `route`, finished with `output`, before any push. */
export const finishedPlan = (attempt: number, route: ScheduleRoute, output: unknown): Event[] => [
  { type: 'step.scheduled', batchId: 'b1', stepId: 'plan', attempt, deadlineAt, route },
  { type: 'step.started', at, batchId: 'b1', stepId: 'plan', attempt },
  {
    type: 'step.finished',
    at,
    batchId: 'b1',
    stepId: 'plan',
    attempt,
    outcome: { kind: 'succeeded', output: output as null },
  },
];
