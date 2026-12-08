// Why `foedrum drop` is refused (ADR 1570), read off a folded state with no command log: the first
// refusal of the command, the reason and the names before each sub-order's own.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { pullRequestKey } from '../../src/engine/pull-request.ts';
import { droppedRefusal } from '../../src/engine/sub-order-dropped.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { subOrderDropped } from '../helpers/sub-order-dropped.ts';
import { subOrderMerged } from '../helpers/sub-order-merged.ts';

const web = 'acme/web';
const routeBy = '2026-12-06T13:00:00.000Z';
const why = 'measured again first';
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

describe('droppedRefusal (ADR 1570)', () => {
  it('refuses nothing for sub-orders that can each take the record', () => {
    assert.equal(droppedRefusal(fold(split), [147, 148], why), undefined);
  });

  it('refuses a reason that is empty or white space only, before it reads a sub-order', () => {
    const needed = 'a reason is needed: say why the sub-orders are not built';
    assert.equal(droppedRefusal(fold(split), [147], ''), needed);
    assert.equal(droppedRefusal(fold(split), [999, 999], '  \t'), needed);
  });

  it('refuses a sub-order named twice, before it reads one', () => {
    assert.equal(droppedRefusal(fold(split), [999, 147, 999], why), '#999 is named twice');
  });

  it('refuses an issue that is no sub-order', () => {
    assert.equal(droppedRefusal(fold(split), [136], why), '#136 is no sub-order of a split order');
  });

  it('refuses a sub-order dropped already, with the reason it was dropped for', () => {
    const state = fold([...split, subOrderDropped(148, why, '136-1')]);
    assert.equal(droppedRefusal(state, [148], 'another'), `#148 already dropped: ${why}`);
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
      droppedRefusal(state, [147], why),
      "#147 was left out of its order's latest breakdown",
    );
  });

  it("refuses a person's entry", () => {
    assert.equal(
      droppedRefusal(fold(split), [149], why),
      "#149 is a person's entry, with no pull request",
    );
  });

  it('refuses a sub-order merged, by a person or by a pull request of its batch', () => {
    const byPerson = fold([...split, subOrderMerged(147, byHand, '136-1')]);
    assert.equal(droppedRefusal(byPerson, [147], why), `#147 already merged in ${byHand}`);
    const byBatch = fold([
      ...split,
      ordered('147-1', 147, '136-1'),
      ...opened('147-1', batchPull),
      eventBuilders['pull_request.ended']({
        batchId: '147-1',
        pullRequest: batchPull,
        state: 'merged',
      }),
    ]);
    assert.equal(droppedRefusal(byBatch, [147], why), `#147 already merged in ${batchPull}`);
  });

  it('refuses a sub-order whose latest batch is on tap with its pull request open', () => {
    const state = fold([...split, ordered('147-1', 147, '136-1'), ...opened('147-1', batchPull)]);
    assert.equal(
      droppedRefusal(state, [147], why),
      '#147 has a live batch (on tap): end it first: foedrum cancel 147',
    );
  });

  it('gives the refusal of the first sub-order in the order named that has one', () => {
    const state = fold([...split, ordered('147-1', 147, '136-1')]);
    assert.equal(
      droppedRefusal(state, [148, 999, 147], why),
      '#999 is no sub-order of a split order',
    );
    assert.match(droppedRefusal(state, [148, 147, 999], why) ?? '', /^#147 has a live batch/);
  });
});
