// A sub-order's pull request names the claimed issue it is part of only where everyone who reads
// that pull request can read the issue's repository (ADR 0300). Events folded into a state, and the
// function called with it: no loop, no network.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { partOfNamed } from '../../src/engine/claim-orders.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Visibility } from '../../src/engine/sibling-pull-requests.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';

const routeBy = '2026-10-26T13:00:00.000Z';
const claimed = 'acme/billing';
const at = 'acme/lib';
// Batch billing-3 brews acme/billing#3, whose order is the Brewery issue 20, split into #21 of acme/lib.
const events: Event[] = [
  eventBuilders['batch.ordered']({
    batchId: 'billing-3',
    order: { issue: 3, repo: claimed },
    routeBy,
  }),
  eventBuilders['effect.applied']({
    key: effectKey.encode({ batchId: 'billing-3', effect: 'order.issue' }),
    result: 20,
  }),
  eventBuilders['order.decomposed']({
    batchId: 'billing-3',
    subOrders: [{ issue: 21, repo: at }],
    dependencies: [],
  }),
  eventBuilders['batch.ordered']({
    batchId: '21-1',
    order: { issue: 21 },
    parentBatchId: 'billing-3',
    routeBy,
  }),
];
const state = fold(events);
const subOrder = state.batches.get('21-1') ?? assert.fail('no batch 21-1');
const named = (readers: Visibility, target: Visibility) =>
  partOfNamed(state, subOrder, at, (repo) => (repo === at ? readers : target));

describe("a sub-order's pull request names its claimed issue by who reads it (ADR 0300)", () => {
  it('names it where every reader of the pull request can read its repository', () => {
    const part = { repo: claimed, issue: 3 };
    assert.deepStrictEqual(named('public', 'public'), part);
    assert.deepStrictEqual(named('private', 'private'), part);
    assert.deepStrictEqual(named('private', 'public'), part);
    assert.deepStrictEqual(named('internal', 'internal'), part);
  });

  it('names none where a reader of the pull request could not read the repository', () => {
    assert.equal(named('public', 'private'), undefined);
    assert.equal(named('public', 'internal'), undefined);
    assert.equal(named('internal', 'private'), undefined);
  });

  it('counts a repository that could not be read as private, and the pull request as public', () => {
    assert.equal(named('public', 'unknown'), undefined);
    assert.equal(named('unknown', 'private'), undefined);
    assert.equal(named('unknown', 'public')?.issue, 3);
  });

  it('names none for a batch that is part of no claimed issue, whoever reads it', () => {
    const own = fold([
      eventBuilders['batch.ordered']({ batchId: '5-1', order: { issue: 5 }, routeBy }),
    ]);
    const batch = own.batches.get('5-1') ?? assert.fail('no batch 5-1');
    assert.equal(
      partOfNamed(own, batch, at, () => 'public'),
      undefined,
    );
  });
});
