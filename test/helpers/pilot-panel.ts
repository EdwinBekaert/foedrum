// The out doc of a pilot's panel, for the tests of its outcomes: each point scaled up into an order,
// sent to more trials or to a rebrew. And the events that record a panel's run and the orders it
// filed.

import type { Event } from '../../src/schemas/events.ts';
import { z } from '../../src/schemas/zod.ts';
import { eventBuilders } from './events.ts';
import { plannedOrder } from './stocktake-walk.ts';

/** Attempt `attempt` of step `stepId`, run and succeeded with `output`. */
export const ran = (stepId: string, attempt: number, output: unknown): Event[] => [
  eventBuilders['step.scheduled']({ stepId, attempt }),
  eventBuilders['step.started']({ stepId, attempt }),
  eventBuilders['step.finished']({
    stepId,
    attempt,
    outcome: { kind: 'succeeded', output: z.json().parse(output) },
  }),
];

/** The orders `issues` filed, as the breakdown after panel attempt `attempt` records them. */
export const filed = (attempt: number, ...issues: (readonly [number, number])[]) =>
  eventBuilders['order.decomposed']({
    subOrders: issues.map(([issue, point]) => ({
      issue,
      repo: 'acme/web',
      entry: `point-${point}`,
    })),
    plan: { stepId: 'panel', attempt },
  });

/** `point` scaled up into an order of acme/web, `point-<n>` unless `id` says otherwise. */
export const scaledUp = (
  point: number,
  id = `point-${point}`,
  more: Record<string, unknown> = {},
) => ({ point, order: plannedOrder(id, { repo: 'acme/web', ...more }) });

export interface PanelAnswer {
  scaleUp?: readonly ReturnType<typeof scaledUp>[];
  moreTrials?: readonly number[];
  rebrew?: readonly { point: number; better: string }[];
}

/** A done panel whose person answered `answer`. */
export const panelDoc = (answer: PanelAnswer) => ({
  status: 'done',
  summary: 'Went over the findings',
  assumptions: [],
  ...answer,
});
