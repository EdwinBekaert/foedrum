// The plan of one sub-order, and the events of a batch that brews it: batch 7-1 planned it, in a
// worktree of the Brewery, and the batch is the plan's entry `api`.

import { join } from 'node:path';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from './events.ts';

const deadlineAt = '2026-10-24T13:00:00.000Z';

/** A plan's out doc of one sub-order, `api` in acme/api, which touches `paths`. */
export const planTouching = (paths: readonly string[]) => ({
  status: 'done',
  summary: 'Planned',
  assumptions: [],
  subOrders: [
    {
      id: 'api',
      title: 'Build the API',
      repo: 'acme/api',
      size: { lines: 200, mechanism: 'one handler' },
      doneWhen: ['GET /api answers 200'],
      touches: paths.map((path) => ({ path })),
      recipe: 'amber',
      why: 'a test can pin it',
      ready: true,
    },
  ],
});

/** `events` of a batch, as the sub-order of a finished plan whose entry touches `paths`. */
export const asSubOrder = (events: readonly Event[], paths: readonly string[]): Event[] => {
  const plan = { batchId: '7-1', stepId: 'plan', attempt: 1 };
  const output = planTouching(paths);
  return [
    eventBuilders['batch.ordered']({ batchId: '7-1', order: { issue: 7 }, routeBy: deadlineAt }),
    eventBuilders['step.scheduled']({ ...plan, deadlineAt }),
    eventBuilders['step.started']({
      ...plan,
      worktree: {
        repo: 'acme/brewery',
        path: join('/work', 'plan-1'),
        branch: 'foedrum/7-1/plan/1',
        commit: 'd'.repeat(40),
      },
    }),
    eventBuilders['step.finished']({ ...plan, outcome: { kind: 'succeeded', output } }),
    ...events.map((event) =>
      event.type === 'batch.ordered'
        ? { ...event, parentBatchId: '7-1', plan: { ...plan, entry: 'api' } }
        : event,
    ),
  ];
};
