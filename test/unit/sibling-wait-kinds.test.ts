// How the sibling section words a wait of each kind between two sub-orders with pull requests.
// Folded events; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { pullRequestKey } from '../../src/engine/pull-request.ts';
import { siblingSection } from '../../src/engine/sibling-pull-requests.ts';
import type { Dependency, Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';

const routeBy = '2026-10-31T13:00:00.000Z';

const opened = (batchId: string, url: string): Event[] => [
  eventBuilders['effect.applied']({ key: effectKey.encode(pullRequestKey(batchId)), result: url }),
  eventBuilders['batch.on_tap']({ batchId, pullRequests: [url] }),
];

/** The section of #2's pull request, in an order whose #3 waits for it by a wait of `kind`. */
const sectionOf = (kind: Dependency['kind']) =>
  siblingSection(
    fold([
      eventBuilders['batch.ordered']({ batchId: '1-1', order: { issue: 1 }, routeBy }),
      eventBuilders['order.decomposed']({
        batchId: '1-1',
        subOrders: [
          { issue: 2, repo: 'acme/lib' },
          { issue: 3, repo: 'acme/web' },
        ],
        dependencies: [{ subOrder: 3, blockedBy: 2, kind }],
      }),
      eventBuilders['batch.on_tap']({ batchId: '1-1', pullRequests: [] }),
      eventBuilders['batch.ordered']({
        batchId: '2-1',
        order: { issue: 2 },
        parentBatchId: '1-1',
        routeBy,
      }),
      eventBuilders['batch.ordered']({
        batchId: '3-1',
        order: { issue: 3 },
        parentBatchId: '1-1',
        routeBy,
      }),
      ...opened('2-1', 'https://github.com/acme/lib/pull/7'),
      ...opened('3-1', 'https://github.com/acme/web/pull/12'),
    ]),
    '2-1',
    () => 'public',
  );

describe('the sibling section: the words of a wait', () => {
  it('words a wait for a branch as a wait for a release', () => {
    assert.match(sectionOf('branch') ?? '', /acme\/web#12 waits for its release/);
  });

  it('refuses a kind it has no words for, rather than call it a release', () => {
    assert.throws(() => sectionOf('tag' as Dependency['kind']), /no words for a wait of kind tag/);
  });
});
