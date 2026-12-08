// Why `foedrum merged` is refused (ADR 1496), read off a folded state with no command log, and the
// two refusals `foedrum drop` shares with it: a sub-order named twice, and one with a live batch.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold, type State } from '../../src/engine/fold.ts';
import { pullRequestKey } from '../../src/engine/pull-request.ts';
import { liveBatchRefusal, mergedRefusal, namedTwice } from '../../src/engine/sub-order-merged.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { subOrderDropped } from '../helpers/sub-order-dropped.ts';
import { subOrderMerged } from '../helpers/sub-order-merged.ts';

const web = 'acme/web';
const routeBy = '2026-12-06T13:00:00.000Z';
const batchPull = 'https://github.com/acme/web/pull/31';
const byHand = 'https://github.com/acme/web/pull/1489';

const ordered = (batchId: string, issue: number, parentBatchId?: string): Event =>
  eventBuilders['batch.ordered']({
    batchId,
    order: { issue },
    ...(parentBatchId === undefined ? {} : { parentBatchId }),
    routeBy,
  });
const opened = (batchId: string, url: string): Event[] => [
  eventBuilders['effect.applied']({ key: effectKey.encode(pullRequestKey(batchId)), result: url }),
  eventBuilders['batch.on_tap']({ batchId, pullRequests: [url] }),
];
const ended = (batchId: string, pullRequest: string, state: 'merged' | 'closed'): Event =>
  eventBuilders['pull_request.ended']({ batchId, pullRequest, state });
/** Order #136, planned by batch 136-1, split into #147 and #148 in acme/web and #149, a person's entry. */
const split: Event[] = [
  ordered('136-1', 136),
  eventBuilders['order.decomposed']({
    batchId: '136-1',
    subOrders: [
      { issue: 147, repo: web },
      { issue: 148, repo: web },
      { issue: 149, repo: web, touches: ['.claude/rules/house.md'] },
    ],
    dependencies: [],
  }),
  eventBuilders['batch.on_tap']({ batchId: '136-1', pullRequests: [] }),
];

describe('namedTwice', () => {
  it('names the first issue given twice, and nothing when each is given once', () => {
    assert.equal(namedTwice([147, 148, 147, 148]), '#147 is named twice');
    assert.equal(namedTwice([148, 147, 147]), '#147 is named twice');
    assert.equal(namedTwice([147, 148]), undefined);
    assert.equal(namedTwice([]), undefined);
  });
});

describe('liveBatchRefusal', () => {
  const refusal = (state: State, issue: number): string | undefined => {
    const subOrder = state.subOrders.get(issue);
    assert.ok(subOrder !== undefined, `#${issue} is a sub-order`);
    return liveBatchRefusal(state, subOrder, issue);
  };

  it('refuses nothing for a sub-order with no batch', () => {
    assert.equal(refusal(fold(split), 147), undefined);
  });

  it('refuses a sub-order whose latest batch is ordered and not ended, with the line that ends it', () => {
    const state = fold([...split, ordered('147-1', 147, '136-1')]);
    assert.match(
      refusal(state, 147) ?? '',
      /^#147 has a live batch \(.+\): end it first: foedrum cancel 147$/,
    );
  });

  it('refuses a sub-order on tap while one of its pull requests is not ended', () => {
    const state = fold([...split, ordered('147-1', 147, '136-1'), ...opened('147-1', batchPull)]);
    assert.equal(
      refusal(state, 147),
      '#147 has a live batch (on tap): end it first: foedrum cancel 147',
    );
  });

  it('refuses nothing once the latest batch is cancelled, or on tap with its pull requests ended', () => {
    const cancelled = fold([
      ...split,
      ordered('147-1', 147, '136-1'),
      eventBuilders['batch.cancelled']({
        batchId: '147-1',
        by: 'ada',
        via: 'terminal',
        at: '2026-12-06T11:00:00.000Z',
      }),
    ]);
    assert.equal(refusal(cancelled, 147), undefined);
    const closed = fold([
      ...split,
      ordered('147-1', 147, '136-1'),
      ...opened('147-1', batchPull),
      ended('147-1', batchPull, 'closed'),
    ]);
    assert.equal(refusal(closed, 147), undefined);
  });

  it('reads the latest batch: an earlier one that ended leaves a later live one refused', () => {
    const state = fold([
      ...split,
      ordered('147-1', 147, '136-1'),
      ...opened('147-1', batchPull),
      ended('147-1', batchPull, 'closed'),
      ordered('147-2', 147, '136-1'),
    ]);
    assert.match(refusal(state, 147) ?? '', /^#147 has a live batch/);
  });
});

describe('mergedRefusal (ADR 1496)', () => {
  it('refuses nothing for sub-orders that can each take the record', () => {
    assert.equal(mergedRefusal(fold(split), [147, 148], byHand), undefined);
  });

  it('refuses a sub-order named twice, before it reads one', () => {
    assert.equal(mergedRefusal(fold(split), [999, 999], byHand), '#999 is named twice');
  });

  it('refuses an issue that is no sub-order', () => {
    assert.equal(
      mergedRefusal(fold(split), [136], byHand),
      '#136 is no sub-order of a split order',
    );
  });

  it("refuses a sub-order its order's latest breakdown left out", () => {
    const state = fold([
      ...split,
      ordered('136-2', 136),
      eventBuilders['order.decomposed']({
        batchId: '136-2',
        subOrders: [{ issue: 148, repo: web }],
        dependencies: [],
      }),
    ]);
    assert.equal(
      mergedRefusal(state, [147], byHand),
      "#147 was left out of its order's latest breakdown",
    );
  });

  it("refuses a person's entry", () => {
    assert.equal(
      mergedRefusal(fold(split), [149], byHand),
      "#149 is a person's entry, with no pull request",
    );
  });

  it('refuses a sub-order dropped, with the reason it was dropped for', () => {
    const state = fold([...split, subOrderDropped(148, 'measured again first', '136-1')]);
    assert.equal(mergedRefusal(state, [148], byHand), '#148 was dropped: measured again first');
  });

  it('refuses a sub-order merged already, by a person or by a pull request of its batch', () => {
    const byPerson = fold([...split, subOrderMerged(147, byHand, '136-1')]);
    assert.equal(mergedRefusal(byPerson, [147], byHand), `#147 already merged in ${byHand}`);
    const byBatch = fold([
      ...split,
      ordered('147-1', 147, '136-1'),
      ...opened('147-1', batchPull),
      ended('147-1', batchPull, 'merged'),
    ]);
    assert.equal(mergedRefusal(byBatch, [147], byHand), `#147 already merged in ${batchPull}`);
  });

  it('refuses a sub-order with a live batch', () => {
    const state = fold([...split, ordered('147-1', 147, '136-1'), ...opened('147-1', batchPull)]);
    assert.equal(
      mergedRefusal(state, [147], byHand),
      '#147 has a live batch (on tap): end it first: foedrum cancel 147',
    );
  });

  it("refuses a pull request outside the sub-order's repository, compared in any case", () => {
    const other = 'https://github.com/acme/lib/pull/9';
    assert.equal(
      mergedRefusal(fold(split), [147], other),
      `${other} is in acme/lib, not in #147's repository acme/web`,
    );
    assert.equal(
      mergedRefusal(fold(split), [147], 'https://github.com/Acme/Web/pull/1489'),
      undefined,
    );
  });

  it('gives the refusal of the first sub-order in the order named that has one', () => {
    const state = fold([...split, subOrderDropped(148, 'measured again first', '136-1')]);
    assert.equal(
      mergedRefusal(state, [147, 999, 148], byHand),
      '#999 is no sub-order of a split order',
    );
  });
});
