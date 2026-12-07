// A person's record that a sub-order's work merged in a pull request no batch of it opened
// (`foedrum merged`, ADR 1496), as the command log records it.

import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from './events.ts';

/**
 * Sub-order `issue` merged in `pullRequest`, recorded by `by` from the terminal while `batchId` was
 * its order's latest batch.
 */
export const subOrderMerged = (
  issue: number,
  pullRequest: string,
  batchId: string,
  by = 'ada',
): Extract<Event, { type: 'sub_order.merged' }> =>
  eventBuilders['sub_order.merged']({
    batchId,
    issue,
    pullRequest,
    by,
    via: 'terminal',
    at: '2026-12-06T12:00:00.000Z',
  });
