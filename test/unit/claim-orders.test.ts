// The Brewery issue that is the order of a claimed target-repository issue: which one a
// batch has, from the ledger alone, how ordering again finds it, and how a batch is named.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { claimOfOrder, claimOrderOf } from '../../src/engine/claim-order-of.ts';
import {
  calledAs,
  liveOrderOf,
  namedBatchId,
  namedWork,
  orderName,
  orderSaid,
  saidAs,
} from '../../src/engine/claim-orders.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold, type State } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';

const routeBy = '2026-10-23T10:00:00.000Z';
const keyOf = (batchId: string, effect: string): string => effectKey.encode({ batchId, effect });
const cancelledAt = '2026-10-23T09:00:00.000Z';
const stateOf = (...events: Event[]): State => fold(events);

describe('claimOrderOf', () => {
  it('has none for a batch of a Brewery issue, or one never ordered', () => {
    const state = stateOf(
      eventBuilders['batch.ordered']({ batchId: '7-1', order: { issue: 7 }, routeBy }),
    );
    assert.deepStrictEqual(claimOrderOf(state, '7-1'), {});
    assert.deepStrictEqual(claimOrderOf(state, 'web-7'), {});
  });

  it('has none until the batch opened its Brewery issue, then that one', () => {
    const before = stateOf(
      eventBuilders['batch.ordered']({
        batchId: 'web-7',
        order: { issue: 7, repo: 'acme/web' },
        routeBy,
      }),
    );
    assert.deepStrictEqual(claimOrderOf(before, 'web-7'), {});
    const after = fold(
      [eventBuilders['effect.applied']({ key: keyOf('web-7', 'order.issue'), result: 200 })],
      before,
    );
    assert.deepStrictEqual(claimOrderOf(after, 'web-7'), { issue: 200 });
  });

  it('gives a batch ordered again the Brewery issue an earlier batch of the issue opened', () => {
    const state = stateOf(
      eventBuilders['batch.ordered']({
        batchId: 'web-7',
        order: { issue: 7, repo: 'acme/web' },
        routeBy,
      }),
      eventBuilders['effect.applied']({ key: keyOf('web-7', 'order.issue'), result: 200 }),
      eventBuilders['batch.ordered']({
        batchId: 'web-7-2',
        order: { issue: 7, repo: 'Acme/Web' },
        routeBy,
      }),
    );
    assert.deepStrictEqual(claimOrderOf(state, 'web-7-2'), { earlier: { issue: 200 }, issue: 200 });
  });

  it('keeps it through the releases that closed it and the batches that reopened it', () => {
    const state = stateOf(
      eventBuilders['batch.ordered']({
        batchId: 'web-7',
        order: { issue: 7, repo: 'acme/web' },
        routeBy,
      }),
      eventBuilders['effect.applied']({ key: keyOf('web-7', 'order.issue'), result: 200 }),
      eventBuilders['effect.applied']({ key: keyOf('web-7', 'release.order') }),
      eventBuilders['batch.ordered']({
        batchId: 'web-7-2',
        order: { issue: 7, repo: 'acme/web' },
        routeBy,
      }),
      eventBuilders['effect.applied']({ key: keyOf('web-7-2', 'order.reopen') }),
      eventBuilders['effect.applied']({ key: keyOf('web-7-2', 'release.order') }),
      eventBuilders['batch.ordered']({
        batchId: 'web-7-3',
        order: { issue: 7, repo: 'acme/web' },
        routeBy,
      }),
    );
    assert.deepStrictEqual(claimOrderOf(state, 'web-7-3'), { earlier: { issue: 200 }, issue: 200 });
  });

  it('forgets one whose close found it gone, so the next batch opens its own', () => {
    const state = stateOf(
      eventBuilders['batch.ordered']({
        batchId: 'web-7',
        order: { issue: 7, repo: 'acme/web' },
        routeBy,
      }),
      eventBuilders['effect.applied']({ key: keyOf('web-7', 'order.issue'), result: 200 }),
      eventBuilders['effect.applied']({ key: keyOf('web-7', 'release.order'), result: 'gone' }),
      eventBuilders['batch.ordered']({
        batchId: 'web-7-2',
        order: { issue: 7, repo: 'acme/web' },
        routeBy,
      }),
    );
    assert.deepStrictEqual(claimOrderOf(state, 'web-7'), { issue: 200 });
    assert.deepStrictEqual(claimOrderOf(state, 'web-7-2'), {});
  });

  it('forgets one a cancel closed, so the next batch opens its own (ADR 0466)', () => {
    const state = stateOf(
      eventBuilders['batch.ordered']({
        batchId: 'web-7',
        order: { issue: 7, repo: 'acme/web' },
        routeBy,
      }),
      eventBuilders['effect.applied']({ key: keyOf('web-7', 'order.issue'), result: 200 }),
      eventBuilders['batch.cancelled']({ batchId: 'web-7', by: 'ann', at: cancelledAt }),
      eventBuilders['effect.applied']({ key: keyOf('web-7', 'release.order') }),
      eventBuilders['batch.ordered']({
        batchId: 'web-7-2',
        order: { issue: 7, repo: 'acme/web' },
        routeBy,
      }),
    );
    assert.deepStrictEqual(claimOrderOf(state, 'web-7'), { issue: 200 });
    assert.deepStrictEqual(claimOrderOf(state, 'web-7-2'), {});
    assert.equal(claimOfOrder(state, 200)?.id, 'web-7', 'the closed issue is still the first one');
  });

  it('forgets the one a cancel closed through the batches that came after it', () => {
    const state = stateOf(
      eventBuilders['batch.ordered']({
        batchId: 'web-7',
        order: { issue: 7, repo: 'acme/web' },
        routeBy,
      }),
      eventBuilders['effect.applied']({ key: keyOf('web-7', 'order.issue'), result: 200 }),
      eventBuilders['batch.cancelled']({ batchId: 'web-7', by: 'ann', at: cancelledAt }),
      eventBuilders['effect.applied']({ key: keyOf('web-7', 'release.order') }),
      eventBuilders['batch.ordered']({
        batchId: 'web-7-2',
        order: { issue: 7, repo: 'acme/web' },
        routeBy,
      }),
      eventBuilders['batch.ordered']({
        batchId: 'web-7-3',
        order: { issue: 7, repo: 'acme/web' },
        routeBy,
      }),
    );
    assert.deepStrictEqual(claimOrderOf(state, 'web-7-3'), {});
  });

  it('keeps the one a merge closed, to reopen: regression test', () => {
    const pullRequest = 'https://github.com/acme/web/pull/12';
    const state = stateOf(
      eventBuilders['batch.ordered']({
        batchId: 'web-7',
        order: { issue: 7, repo: 'acme/web' },
        routeBy,
      }),
      eventBuilders['effect.applied']({ key: keyOf('web-7', 'order.issue'), result: 200 }),
      eventBuilders['batch.on_tap']({ batchId: 'web-7', pullRequests: [pullRequest] }),
      eventBuilders['pull_request.ended']({ batchId: 'web-7', pullRequest, state: 'merged' }),
      eventBuilders['effect.applied']({ key: keyOf('web-7', 'release.order') }),
      eventBuilders['batch.ordered']({
        batchId: 'web-7-2',
        order: { issue: 7, repo: 'acme/web' },
        routeBy,
      }),
    );
    assert.deepStrictEqual(claimOrderOf(state, 'web-7-2'), { earlier: { issue: 200 }, issue: 200 });
  });

  it('says when the batch found the earlier one gone, and takes the one it opened instead', () => {
    const found = stateOf(
      eventBuilders['batch.ordered']({
        batchId: 'web-7',
        order: { issue: 7, repo: 'acme/web' },
        routeBy,
      }),
      eventBuilders['effect.applied']({ key: keyOf('web-7', 'order.issue'), result: 200 }),
      eventBuilders['batch.ordered']({
        batchId: 'web-7-2',
        order: { issue: 7, repo: 'acme/web' },
        routeBy,
      }),
      eventBuilders['effect.applied']({ key: keyOf('web-7-2', 'order.reopen'), result: 'gone' }),
    );
    assert.deepStrictEqual(claimOrderOf(found, 'web-7-2'), {
      earlier: { issue: 200, gone: true },
    });
    const replaced = fold(
      [
        eventBuilders['effect.applied']({ key: keyOf('web-7-2', 'order.issue'), result: 201 }),
        eventBuilders['batch.ordered']({
          batchId: 'web-7-3',
          order: { issue: 7, repo: 'acme/web' },
          routeBy,
        }),
      ],
      found,
    );
    assert.deepStrictEqual(claimOrderOf(replaced, 'web-7-2'), {
      earlier: { issue: 200, gone: true },
      issue: 201,
    });
    assert.deepStrictEqual(claimOrderOf(replaced, 'web-7-3'), {
      earlier: { issue: 201 },
      issue: 201,
    });
    assert.equal(claimOfOrder(replaced, 201)?.id, 'web-7-3');
    assert.equal(claimOfOrder(replaced, 200)?.id, 'web-7');
  });

  it('counts only the batches of the same issue in the same repository', () => {
    const state = stateOf(
      eventBuilders['batch.ordered']({
        batchId: 'api-7',
        order: { issue: 7, repo: 'acme/api' },
        routeBy,
      }),
      eventBuilders['effect.applied']({ key: keyOf('api-7', 'order.issue'), result: 300 }),
      eventBuilders['batch.ordered']({
        batchId: 'web-8',
        order: { issue: 8, repo: 'acme/web' },
        routeBy,
      }),
      eventBuilders['effect.applied']({ key: keyOf('web-8', 'order.issue'), result: 301 }),
      eventBuilders['batch.ordered']({
        batchId: 'web-7',
        order: { issue: 7, repo: 'acme/web' },
        routeBy,
      }),
    );
    assert.deepStrictEqual(claimOrderOf(state, 'web-7'), {});
  });

  for (const result of ['200', 0, -1, 1.5, 2 ** 53, null]) {
    it(`ignores a recorded result that is no positive integer: ${String(result)}`, () => {
      const state = stateOf(
        eventBuilders['batch.ordered']({
          batchId: 'web-7',
          order: { issue: 7, repo: 'acme/web' },
          routeBy,
        }),
        eventBuilders['effect.applied']({ key: keyOf('web-7', 'order.issue'), result }),
      );
      assert.deepStrictEqual(claimOrderOf(state, 'web-7'), {});
    });
  }

  it('takes the smallest issue number there is', () => {
    const state = stateOf(
      eventBuilders['batch.ordered']({
        batchId: 'web-7',
        order: { issue: 7, repo: 'acme/web' },
        routeBy,
      }),
      eventBuilders['effect.applied']({ key: keyOf('web-7', 'order.issue'), result: 1 }),
    );
    assert.deepStrictEqual(claimOrderOf(state, 'web-7'), { issue: 1 });
  });
});

describe('claimOfOrder', () => {
  it('finds the latest claimed batch whose order is the Brewery issue', () => {
    const state = stateOf(
      eventBuilders['batch.ordered']({
        batchId: 'web-7',
        order: { issue: 7, repo: 'acme/web' },
        routeBy,
      }),
      eventBuilders['effect.applied']({ key: keyOf('web-7', 'order.issue'), result: 200 }),
      eventBuilders['batch.ordered']({
        batchId: 'web-7-2',
        order: { issue: 7, repo: 'Acme/Web' },
        routeBy,
      }),
      eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy }),
    );
    assert.equal(claimOfOrder(state, 200)?.id, 'web-7-2');
    assert.equal(claimOfOrder(state, 12), undefined);
    assert.equal(claimOfOrder(state, 7), undefined);
  });
});

describe('orderName', () => {
  const state = stateOf(
    eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy }),
    eventBuilders['batch.ordered']({
      batchId: 'web-7',
      order: { issue: 7, repo: 'acme/web' },
      routeBy,
    }),
    eventBuilders['effect.applied']({ key: keyOf('web-7', 'order.issue'), result: 200 }),
    eventBuilders['batch.ordered']({
      batchId: 'api-9',
      order: { issue: 9, repo: 'acme/api' },
      routeBy,
    }),
    eventBuilders['batch.ordered']({
      batchId: 'web-7-2',
      order: { issue: 7, repo: 'acme/web' },
      routeBy,
    }),
    // An id targetBatchId never makes, as a test or an older log may hold.
    eventBuilders['batch.ordered']({
      batchId: 'claimed',
      order: { issue: 4, repo: 'acme/app' },
      routeBy,
    }),
  );
  const name = (batchId: string): string => {
    const batch = state.batches.get(batchId);
    return batch === undefined ? assert.fail(batchId) : orderName(state, batch);
  };

  it('names a Brewery issue #<n>', () => {
    assert.equal(name('12-1'), '#12');
  });

  it('names a claimed issue by its Brewery issue and <alias>#<n>', () => {
    assert.equal(name('web-7'), '#200 (web#7)');
  });

  it('names a claimed issue <alias>#<n> until its Brewery issue is opened', () => {
    assert.equal(name('api-9'), 'api#9');
  });

  it('names a batch ordered again by the alias its id starts with', () => {
    assert.equal(name('web-7-2'), '#200 (web#7)');
  });

  it('names a claimed issue owner/name#<n> when its batch id has no alias', () => {
    assert.equal(name('claimed'), 'acme/app#4');
  });
});

// A batch id names no work: a line offers the number of its issue's batches, the latest
// or not, and `<alias>#<n>` until the Brewery issue is open.
describe('how a line names a batch', () => {
  const state = stateOf(
    eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy }),
    eventBuilders['batch.ordered']({ batchId: '12-2', order: { issue: 12 }, routeBy }),
    eventBuilders['batch.ordered']({
      batchId: 'web-7',
      order: { issue: 7, repo: 'acme/web' },
      routeBy,
    }),
    eventBuilders['effect.applied']({ key: keyOf('web-7', 'order.issue'), result: 200 }),
    eventBuilders['batch.ordered']({
      batchId: 'web-7-2',
      order: { issue: 7, repo: 'acme/web' },
      routeBy,
    }),
    eventBuilders['batch.ordered']({
      batchId: 'api-9',
      order: { issue: 9, repo: 'acme/api' },
      routeBy,
    }),
    eventBuilders['batch.ordered']({
      batchId: 'api-9-2',
      order: { issue: 9, repo: 'acme/api' },
      routeBy,
    }),
  );
  const batch = (batchId: string) => {
    const found = state.batches.get(batchId);
    return found === undefined ? assert.fail(batchId) : found;
  };

  describe('calledAs', () => {
    it("gives the number of a Brewery issue's latest batch: regression test", () => {
      assert.equal(calledAs(state, batch('12-2')), '12');
    });

    it("gives the number of a Brewery issue's older batch, not its id", () => {
      assert.equal(calledAs(state, batch('12-1')), '12');
    });

    it("gives the Brewery issue's number to an older batch of a claimed issue, not its id", () => {
      assert.equal(calledAs(state, batch('web-7')), '200');
    });

    it("gives the Brewery issue's number to the latest batch of a claimed issue: regression test", () => {
      assert.equal(calledAs(state, batch('web-7-2')), '200');
    });

    it('gives <alias>#<n> to an older batch before the Brewery issue is open, not its id', () => {
      assert.equal(calledAs(state, batch('api-9')), 'api#9');
    });

    it('gives <alias>#<n> to the latest batch before the Brewery issue is open: regression test', () => {
      assert.equal(calledAs(state, batch('api-9-2')), 'api#9');
    });
  });

  describe('saidAs', () => {
    it("says #<n> of an older batch of a Brewery issue, never 'batch <id>'", () => {
      assert.equal(saidAs(state, batch('12-1')), '#12');
    });

    it("says the Brewery issue's #<n> of an older batch of a claimed issue", () => {
      assert.equal(saidAs(state, batch('web-7')), '#200');
    });

    it('says <alias>#<n> of an older batch before the Brewery issue is open', () => {
      assert.equal(saidAs(state, batch('api-9')), 'api#9');
    });

    it('says #<n> of the latest batch: regression test', () => {
      assert.equal(saidAs(state, batch('12-2')), '#12');
      assert.equal(saidAs(state, batch('web-7-2')), '#200');
    });
  });
});

describe('namedBatchId', () => {
  const state = stateOf(
    eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy }),
    eventBuilders['batch.ordered']({ batchId: '12-2', order: { issue: 12 }, routeBy }),
    eventBuilders['batch.ordered']({
      batchId: 'web-7',
      order: { issue: 7, repo: 'acme/web' },
      routeBy,
    }),
    eventBuilders['effect.applied']({ key: keyOf('web-7', 'order.issue'), result: 200 }),
    eventBuilders['batch.ordered']({
      batchId: 'web-7-2',
      order: { issue: 7, repo: 'acme/web' },
      routeBy,
    }),
    eventBuilders['batch.ordered']({
      batchId: 'api-9',
      order: { issue: 9, repo: 'acme/api' },
      routeBy,
    }),
  );

  it("refuses a Brewery issue's batch id with the number of its issue", () => {
    assert.deepStrictEqual(namedBatchId(state, '12-2', 'retry'), {
      refused: '12-2 is Brewery issue #12; foedrum retry 12',
    });
  });

  it("refuses a claimed batch's id with the number of its Brewery issue, as <alias>#<n> is refused", () => {
    assert.deepStrictEqual(namedBatchId(state, 'web-7-2', 'recipe'), {
      refused: 'web-7-2 is Brewery issue #200; foedrum recipe 200',
    });
  });

  it('refuses the id of an older batch with the same number, which means its latest', () => {
    assert.deepStrictEqual(namedBatchId(state, '12-1', 'cancel'), {
      refused: '12-1 is Brewery issue #12; foedrum cancel 12',
    });
    assert.deepStrictEqual(namedBatchId(state, 'web-7', 'cancel'), {
      refused: 'web-7 is Brewery issue #200; foedrum cancel 200',
    });
  });

  it('names the command it was given in its refusal and in the line it offers', () => {
    for (const command of ['approve', 'rewind', 'takeover']) {
      assert.deepStrictEqual(namedBatchId(state, 'web-7-2', command), {
        refused: `web-7-2 is Brewery issue #200; foedrum ${command} 200`,
      });
    }
  });

  it('offers <alias>#<n> for a claimed batch whose Brewery issue is not open yet', () => {
    const { refused } = namedBatchId(state, 'api-9', 'skip');
    assert.match(refused, /^api-9 is [^;]+; foedrum skip api#9$/);
  });

  it('refuses a batch id the log has not, naming it', () => {
    const { refused } = namedBatchId(state, '99-1', 'retry');
    assert.match(refused, /99-1/);
    assert.doesNotMatch(refused, /foedrum retry \d/);
  });
});

describe('the Brewery issue of a target issue that a cancel closed (ADR 0466)', () => {
  const pullRequest = 'https://github.com/acme/web/pull/12';
  const target = { issue: 7, repo: 'acme/web' };
  const repoOf = (alias: string): string | undefined => (alias === 'web' ? 'acme/web' : undefined);
  const live = stateOf(
    eventBuilders['batch.ordered']({
      batchId: 'web-7',
      order: { issue: 7, repo: 'acme/web' },
      routeBy,
    }),
    eventBuilders['effect.applied']({ key: keyOf('web-7', 'order.issue'), result: 200 }),
  );
  const cancelClosed = fold(
    [
      eventBuilders['batch.cancelled']({ batchId: 'web-7', by: 'ann', at: cancelledAt }),
      eventBuilders['effect.applied']({ key: keyOf('web-7', 'release.order') }),
    ],
    live,
  );
  const mergeClosed = fold(
    [
      eventBuilders['batch.on_tap']({ batchId: 'web-7', pullRequests: [pullRequest] }),
      eventBuilders['pull_request.ended']({ batchId: 'web-7', pullRequest, state: 'merged' }),
      eventBuilders['effect.applied']({ key: keyOf('web-7', 'release.order') }),
    ],
    live,
  );

  it('is alive while its batch is: regression test', () => {
    assert.equal(liveOrderOf(live, target), 200);
  });

  it('is gone once a cancel closed it, as when it was deleted', () => {
    assert.equal(liveOrderOf(cancelClosed, target), undefined);
  });

  it('is alive after a merge closed it, since a new order reopens it: regression test', () => {
    assert.equal(liveOrderOf(mergeClosed, target), 200);
  });

  it('leaves <alias>#<n> the target issue once a cancel closed its Brewery issue', () => {
    const named = namedWork(cancelClosed, { alias: 'web', issue: 7 }, repoOf, 'order');
    assert.deepStrictEqual(named, {
      order: target,
      batch: cancelClosed.batches.get('web-7'),
      name: 'web#7',
    });
  });

  it('refuses <alias>#<n> with the number to use after a merge closed it: regression test', () => {
    assert.deepStrictEqual(namedWork(mergeClosed, { alias: 'web', issue: 7 }, repoOf, 'order'), {
      refused: 'web#7 is Brewery issue #200; foedrum order 200',
    });
  });

  it('names the target issue by owner/name#<n> in a refusal once a cancel closed its Brewery issue', () => {
    assert.equal(orderSaid(cancelClosed, target), 'acme/web#7');
  });
});
