// Events of claimed orders for the tests of the lists a brewer reads about the Brewery's other
// orders: a claimed target issue ordered with the Brewery issue that is its order, the check of its
// issue part, and what ends it.

import { effectKey } from '../../src/engine/effect-key.ts';
import { orderEffects } from '../../src/engine/issue-claims.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from './events.ts';

export const routeBy = '2026-12-31T00:00:00.000Z';

/** The claimed issue `repo#issue` ordered as batch `batchId`, its order the Brewery issue `brewery`. */
export const claimed = (
  batchId: string,
  issue: number,
  brewery: number,
  repo = 'acme/web',
): Event[] => [
  eventBuilders['batch.ordered']({ batchId, order: { issue, repo }, routeBy }),
  eventBuilders['effect.applied']({
    key: effectKey.encode({ batchId, effect: orderEffects.open }),
    result: brewery,
  }),
];

/** The Brewery issue `issue` ordered as batch `batchId`: no target repository. */
export const breweryOrder = (batchId: string, issue: number): Event[] => [
  eventBuilders['batch.ordered']({ batchId, order: { issue }, routeBy }),
];

/** The secret scan and the sanitizer passed the issue part of `batchId`'s issue as it stood at `at`. */
export const issueChecked = (batchId: string, at: string): Event => ({
  type: 'order.checked',
  batchId,
  parts: [{ part: { what: 'issue' }, at }],
});

/** A person cancelled `batchId` at `at`. */
export const cancelledAt = (batchId: string, at: string): Event =>
  eventBuilders['batch.cancelled']({ batchId, at });

/**
 * A person closed the report `batchId` by its verdict: it was Stuck asking at `stuckAt`, and is on
 * tap with no pull request.
 */
export const closedByVerdict = (batchId: string, stuckAt: string): Event[] => [
  eventBuilders['batch.stuck']({ batchId, at: stuckAt }),
  eventBuilders['batch.resumed']({
    batchId,
    action: 'answer',
    closed: { verdict: 'not_a_bug', evidence: ['Not a bug'] },
  }),
  eventBuilders['batch.on_tap']({ batchId, pullRequests: [] }),
];

/** `batchId` is on tap with `pullRequests`. */
export const onTap = (batchId: string, ...pullRequests: string[]): Event =>
  eventBuilders['batch.on_tap']({ batchId, pullRequests });
