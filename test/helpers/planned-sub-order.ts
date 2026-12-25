// A planning batch whose plan has one sub-order that turns test-first off: the events that come
// before the sub-order's own batch, and the plan entry that batch is ordered from.

import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from './events.ts';

const at = '2026-11-10T10:00:00.000Z';
const plan = { batchId: '7-1', stepId: 'plan', attempt: 1 };

/** The entry to order the sub-order's batch from, its parent the planning batch. */
export const testFirstOffEntry = { ...plan, entry: 'api' };

/** The planning batch `7-1`, whose plan entry names `recipe` and `"testFirst": false`. */
export const testFirstOffPlan = (recipe = 'deep-brew'): Event[] => [
  eventBuilders['batch.ordered']({ batchId: plan.batchId, order: { issue: 7 }, routeBy: at }),
  eventBuilders['step.scheduled']({ ...plan, deadlineAt: at }),
  eventBuilders['step.started']({ ...plan, at }),
  eventBuilders['step.finished']({
    ...plan,
    at,
    outcome: {
      kind: 'succeeded',
      output: {
        status: 'done',
        summary: 'Planned',
        assumptions: [],
        subOrders: [
          {
            id: testFirstOffEntry.entry,
            title: 'Move the sums',
            repo: 'acme/api',
            size: { lines: 40, mechanism: 'one move' },
            doneWhen: ['the sums are in their own module'],
            touches: [{ path: 'src/add.mjs' }],
            dependencies: [],
            recipe,
            why: 'a refactor',
            ready: true,
            testFirst: false,
            testFirstOff: 'it only moves code',
          },
        ],
      },
    },
  }),
];
