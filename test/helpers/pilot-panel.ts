// The out doc of a pilot's panel, for the tests of its outcomes: each point scaled up into an order,
// sent to more trials or to a rebrew.

import { plannedOrder } from './stocktake-walk.ts';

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
