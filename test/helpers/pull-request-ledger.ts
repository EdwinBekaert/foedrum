// Events of a claimed order's pull request for the tests of the lists a brewer reads about the
// Brewery's other orders: the one its ledger opened, and how it ended and when.

import { effectKey } from '../../src/engine/effect-key.ts';
import { pullRequestKey } from '../../src/engine/pull-request.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from './events.ts';

/** The ledger recorded that `batchId` opened the pull request `url`. */
export const ledgerOpened = (batchId: string, url: string): Event =>
  eventBuilders['effect.applied']({
    key: effectKey.encode(pullRequestKey(batchId)),
    result: url,
  });

/** The pull request `url` of `batchId` ended as `state` at `at`. */
export const endedAs = (
  batchId: string,
  url: string,
  state: 'merged' | 'closed',
  at: string,
): Event => eventBuilders['pull_request.ended']({ batchId, pullRequest: url, state, at });
