// A person's record that a sub-order is not built (`foedrum drop`, ADR 1570), as the command log
// records it.

import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from './events.ts';

/**
 * Sub-order `issue` dropped for `reason`, recorded by `by` from the terminal while `batchId` was
 * its order's latest batch.
 */
export const subOrderDropped = (
  issue: number,
  reason: string,
  batchId: string,
  by = 'ada',
): Extract<Event, { type: 'sub_order.dropped' }> =>
  eventBuilders['sub_order.dropped']({
    batchId,
    issue,
    reason,
    by,
    via: 'terminal',
    at: '2026-12-06T12:00:00.000Z',
  });
