// The events of one attempt of the `plan` step that was scheduled along a route, started and
// finished, with no push after it (#1323): a round whose action did not run, or has not yet.

import type { Event, ScheduleRoute } from '../../src/schemas/events.ts';
import { eventBuilders } from './events.ts';

const deadlineAt = '2026-10-15T13:00:00.000Z';

/** Attempt `attempt` of `plan` along `route`, finished with `output`, before any push. */
export const finishedPlan = (attempt: number, route: ScheduleRoute, output: unknown): Event[] => [
  eventBuilders['step.scheduled']({ stepId: 'plan', attempt, deadlineAt, route }),
  eventBuilders['step.started']({ stepId: 'plan', attempt }),
  eventBuilders['step.finished']({
    stepId: 'plan',
    attempt,
    outcome: { kind: 'succeeded', output: output as null },
  }),
];
