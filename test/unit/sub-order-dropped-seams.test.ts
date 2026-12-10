// Where a sub-order a person dropped (ADR 1570) meets the record that a sub-order merged by hand
// (ADR 1496) and the claim of a split order (ADR 0545): a dropped sub-order takes no merge record,
// and the claim waits for the sub-orders that are neither merged nor dropped.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { claimEffects } from '../../src/engine/claim-effects.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold, type State } from '../../src/engine/fold.ts';
import type { Claimant } from '../../src/engine/issue-claims.ts';
import { splitMerged } from '../../src/engine/order-end.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeGitHub } from '../helpers/fake-github.ts';
import { fakeRecipes } from '../helpers/fake-recipes.ts';
import { subOrderDropped } from '../helpers/sub-order-dropped.ts';
import { subOrderMerged } from '../helpers/sub-order-merged.ts';

const routeBy = '2026-12-06T13:00:00.000Z';
const why = 'measured again first';
const pullRequest = 'https://github.com/acme/web/pull/1489';

/** Order #136, planned by batch 136-1, split into #147 and #148, both in acme/web. */
const split: Event[] = [
  eventBuilders['batch.ordered']({ batchId: '136-1', order: { issue: 136 }, routeBy }),
  eventBuilders['order.decomposed']({
    batchId: '136-1',
    subOrders: [
      { issue: 147, repo: 'acme/web' },
      { issue: 148, repo: 'acme/web' },
    ],
    dependencies: [],
  }),
  eventBuilders['batch.on_tap']({ batchId: '136-1', pullRequests: [] }),
];

const batchOf = (state: State) => state.batches.get('136-1') ?? assert.fail('no batch 136-1');

describe('a sub-order a person dropped, beside the other records (ADR 1570)', () => {
  it('takes no record that it merged by hand, and says it was dropped and why', () => {
    const store = openSqliteEventStore(':memory:');
    try {
      store.withTransaction((tx) => {
        for (const event of [...split, subOrderDropped(148, why, '136-1')]) tx.append(event);
      });
      const log = createCommandLog({ store, recipes: fakeRecipes({}) });
      const now = new Date('2026-12-06T12:00:00.000Z');
      const decision = log.issue(
        { kind: 'merged', subOrders: [148], pullRequest, by: 'ada', via: 'terminal' },
        now,
      );
      assert.deepEqual(decision, { kind: 'refused', reason: `#148 was dropped: ${why}` });
    } finally {
      store.close();
    }
  });

  it('lets the claim of a split order go once the others merged', () => {
    const state = fold([
      ...split,
      subOrderMerged(147, pullRequest, '136-1'),
      subOrderDropped(148, why, '136-1'),
    ]);
    assert.equal(splitMerged(state, batchOf(state)), true);
  });

  it('keeps the claim of a split order while another sub-order is neither merged nor dropped', () => {
    const state = fold([...split, subOrderDropped(148, why, '136-1')]);
    assert.equal(splitMerged(state, batchOf(state)), false);
  });
});

describe('the claim of an order split into sub-orders, with a sub-order dropped (ADR 1570)', () => {
  const repo = 'acme/web';
  const alice: Claimant = { brewery: 'alice/brewery', login: 'alice' };
  /** Batch web-7 brews acme/web#7, whose order is the Brewery issue 40, split into #41 and #42. */
  const claimed: Event[] = [
    eventBuilders['batch.ordered']({ batchId: 'web-7', order: { issue: 7, repo }, routeBy }),
    eventBuilders['effect.applied']({
      key: effectKey.encode({ batchId: 'web-7', effect: 'order.issue' }),
      result: 40,
    }),
    eventBuilders['order.decomposed']({
      batchId: 'web-7',
      subOrders: [
        { issue: 41, repo: 'acme/api' },
        { issue: 42, repo: 'acme/api' },
      ],
    }),
    eventBuilders['batch.on_tap']({ batchId: 'web-7' }),
  ];

  /** The effects due for batch web-7 after `events`, and the comments its release put on #7. */
  const release = async (...events: Event[]) => {
    const github = fakeGitHub();
    const effects = claimEffects({
      claimant: alice,
      marks: github.marks(alice.login),
      claims: github.host,
      intakeLabel: () => 'foedrum:brew',
    });
    const keys = effects.due(fold([...claimed, ...events]), 'web-7');
    const comment = keys.find(({ effect }) => effect === 'release.comment');
    if (comment !== undefined) await effects.target.apply(effectKey.encode(comment));
    return {
      due: keys.map(({ effect }) => effect),
      comments: github.issue(repo, 7).comments.map(({ body }) => body),
    };
  };

  it('releases once the others merged, saying the target issue stays open for a person to decide', async () => {
    const { due, comments } = await release(
      subOrderMerged(41, 'https://github.com/acme/api/pull/5', 'web-7'),
      subOrderDropped(42, why, 'web-7'),
    );
    assert.ok(due.includes('release.comment'), due.join(', '));
    assert.ok(due.includes('release.order'), due.join(', '));
    assert.ok(!due.includes('release.target'), due.join(', '));
    assert.match(comments.at(-1) ?? '', /released its claim.*stays open/);
    assert.doesNotMatch(comments.at(-1) ?? '', /were merged/);
  });

  it('releases once every sub-order was dropped, without saying that a pull request merged', async () => {
    const { due, comments } = await release(
      subOrderDropped(41, why, 'web-7'),
      subOrderDropped(42, why, 'web-7'),
    );
    assert.ok(due.includes('release.comment'), due.join(', '));
    assert.ok(due.includes('release.ref'), due.join(', '));
    assert.match(comments.at(-1) ?? '', /released its claim.*ended without a pull request/);
    assert.doesNotMatch(comments.at(-1) ?? '', /were merged/);
  });

  it('keeps the claim while the other sub-order is neither merged nor dropped', async () => {
    const { due } = await release(subOrderDropped(42, why, 'web-7'));
    assert.ok(due.includes('claim.label'), due.join(', '));
    assert.ok(!due.includes('release.comment'), due.join(', '));
  });
});
