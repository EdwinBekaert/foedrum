// `foedrum merged` in the engine (ADR 1496): a person records that sub-orders' work merged in a
// pull request no batch of theirs opened. decide records one event per sub-order, or none when one
// is refused, and from then on the sub-order counts as merged wherever a batch's merged pull
// request counts. Recorded events through the command log on an in-memory store.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold, InvalidLogError } from '../../src/engine/fold.ts';
import { pullRequestKey } from '../../src/engine/pull-request.ts';
import { mergedOf, readySubOrders, releaseWaits } from '../../src/engine/ready-set.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipes } from '../helpers/fake-recipes.ts';
import { subOrderDropped } from '../helpers/sub-order-dropped.ts';
import { subOrderMerged } from '../helpers/sub-order-merged.ts';

const web = 'acme/web';
const lib = 'acme/lib';
const routeBy = '2026-12-06T13:00:00.000Z';
const now = new Date('2026-12-06T12:00:00.000Z');
/** The pull request a person merged by hand, in acme/web. */
const byHand = 'https://github.com/acme/web/pull/1489';
const batchPull = 'https://github.com/acme/web/pull/31';

const cancelledAt = '2026-12-06T11:00:00.000Z';
/**
 * Order #136, planned by batch 136-1, split into #144 (count), #145 blocked by its code, #146
 * blocked by its release, and #147, all in acme/web; #148 in acme/lib. #144's batch 144-1 was
 * cancelled.
 */
const split: Event[] = [
  eventBuilders['batch.ordered']({ batchId: '136-1', order: { issue: 136 }, routeBy }),
  eventBuilders['order.decomposed']({
    batchId: '136-1',
    subOrders: [
      { issue: 144, repo: web },
      { issue: 145, repo: web },
      { issue: 146, repo: web },
      { issue: 147, repo: web },
      { issue: 148, repo: lib },
    ],
    dependencies: [
      { subOrder: 145, blockedBy: 144, kind: 'code' },
      { subOrder: 146, blockedBy: 144, kind: 'release' },
    ],
  }),
  eventBuilders['batch.on_tap']({ batchId: '136-1', pullRequests: [] }),
  eventBuilders['batch.ordered']({
    batchId: '144-1',
    order: { issue: 144 },
    parentBatchId: '136-1',
    routeBy,
  }),
  eventBuilders['batch.cancelled']({
    batchId: '144-1',
    by: 'ada',
    via: 'terminal',
    at: cancelledAt,
  }),
];
/** #147's batch 147-1, ordered from 136-1. */
const ordered147 = eventBuilders['batch.ordered']({
  batchId: '147-1',
  order: { issue: 147 },
  parentBatchId: '136-1',
  routeBy,
});
/** Batch 147-1 on tap, with the pull request it opened. */
const openedFor147: Event[] = [
  ordered147,
  eventBuilders['effect.applied']({
    key: effectKey.encode(pullRequestKey('147-1')),
    result: batchPull,
  }),
  eventBuilders['batch.on_tap']({ batchId: '147-1', pullRequests: [batchPull] }),
];

describe('foedrum merged in the engine (ADR 1496)', () => {
  let store: EventStore;
  let log: CommandLog;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes: fakeRecipes({}) });
  });
  afterEach(() => store.close());

  const append = (events: readonly Event[]): void =>
    store.withTransaction((tx) => {
      for (const event of events) tx.append(event);
    });
  const events = (): Event[] => store.eventsAfter(0).map(({ event }) => event);
  const state = () => fold(events());
  const merged = (subOrders: readonly number[], pullRequest = byHand) =>
    log.issue({ kind: 'merged', subOrders, pullRequest, by: 'ada', via: 'terminal' }, now);
  /** The reason `merged` was refused with; it fails the test when it was accepted. */
  const refusal = (subOrders: readonly number[], pullRequest = byHand): string => {
    const before = events().length;
    const decision = merged(subOrders, pullRequest);
    assert.equal(decision.kind, 'refused', JSON.stringify(decision));
    assert.equal(events().length, before, 'nothing is recorded');
    return decision.kind === 'refused' ? decision.reason : '';
  };

  it('records one event per sub-order, with who and from where', () => {
    append(split);
    assert.equal(merged([144, 147]).kind, 'accepted');
    const recorded = events().filter(({ type }) => type === 'sub_order.merged');
    assert.deepEqual(
      recorded.map((event) => ({ ...event, at: '' })),
      [
        { ...subOrderMerged(144, byHand, '136-1'), at: '' },
        { ...subOrderMerged(147, byHand, '136-1'), at: '' },
      ],
    );
    assert.equal(recorded[0]?.type === 'sub_order.merged' && recorded[0].at, now.toISOString());
  });

  it("counts the sub-order's pull request as merged, which leaves its code dependant to its Brewery issue's links, ready before and after", () => {
    append(split);
    assert.deepEqual(mergedOf(state(), 144), []);
    assert.ok(
      readySubOrders(state()).some(({ issue }) => issue === 145),
      'ready before',
    );
    merged([144]);
    assert.deepEqual(mergedOf(state(), 144), [byHand]);
    assert.ok(
      readySubOrders(state()).some(({ issue }) => issue === 145),
      'ready after',
    );
  });

  it('accepts a sub-order no batch ever brewed, which the intake then never orders', () => {
    append(split);
    assert.ok(
      readySubOrders(state()).some(({ issue }) => issue === 147),
      'ready before',
    );
    assert.equal(merged([147]).kind, 'accepted');
    assert.ok(!readySubOrders(state()).some(({ issue }) => issue === 147), 'never ordered after');
  });

  it("readies a release dependant only on a release recorded after the merge, as a batch's", () => {
    append([
      ...split,
      eventBuilders['release.observed']({ repo: web, package: 'web', version: 'v1.0.0' }),
    ]);
    merged([144]);
    assert.ok(!readySubOrders(state()).some(({ issue }) => issue === 146), 'an earlier release');
    assert.deepEqual(releaseWaits(state()), [{ repo: web, blockers: [[byHand]] }]);
    append([eventBuilders['release.observed']({ repo: web, package: 'web', version: 'v1.1.0' })]);
    assert.ok(
      readySubOrders(state()).some(({ issue }) => issue === 146),
      'a later release',
    );
    assert.deepEqual(releaseWaits(state()), []);
  });

  it('accepts a sub-order whose latest batch was cancelled after an earlier one’s pull request closed', () => {
    append([
      ...split,
      eventBuilders['batch.ordered']({
        batchId: '144-2',
        order: { issue: 144 },
        parentBatchId: '136-1',
        routeBy,
      }),
      eventBuilders['effect.applied']({
        key: effectKey.encode(pullRequestKey('144-2')),
        result: batchPull,
      }),
      eventBuilders['batch.on_tap']({ batchId: '144-2', pullRequests: [batchPull] }),
      eventBuilders['pull_request.ended']({
        batchId: '144-2',
        pullRequest: batchPull,
        state: 'closed',
      }),
      eventBuilders['batch.ordered']({
        batchId: '144-3',
        order: { issue: 144 },
        parentBatchId: '136-1',
        routeBy,
      }),
      eventBuilders['batch.cancelled']({
        batchId: '144-3',
        by: 'ada',
        via: 'terminal',
        at: cancelledAt,
      }),
    ]);
    assert.equal(merged([144]).kind, 'accepted');
    assert.deepEqual(mergedOf(state(), 144), [byHand]);
  });

  it('accepts a sub-order whose latest batch is on tap with its pull request closed', () => {
    append([
      ...split,
      ...openedFor147,
      eventBuilders['pull_request.ended']({
        batchId: '147-1',
        pullRequest: batchPull,
        state: 'closed',
      }),
    ]);
    assert.equal(merged([147]).kind, 'accepted');
  });

  it('refuses a second record of the same sub-order: the command typed twice', () => {
    append(split);
    assert.equal(merged([144]).kind, 'accepted');
    assert.match(
      refusal([144]),
      /#144 already merged in https:\/\/github\.com\/acme\/web\/pull\/1489/,
    );
  });

  it('still refuses the second record after a restart, on a command log opened again', () => {
    append(split);
    merged([144]);
    log = createCommandLog({ store, recipes: fakeRecipes({}) });
    assert.match(refusal([144]), /#144 already merged/);
    assert.deepEqual(mergedOf(state(), 144), [byHand]);
  });

  it('refuses a sub-order one of whose batches merged a pull request', () => {
    append([
      ...split,
      ...openedFor147,
      eventBuilders['pull_request.ended']({
        batchId: '147-1',
        pullRequest: batchPull,
        state: 'merged',
      }),
    ]);
    assert.match(
      refusal([147]),
      /#147 already merged in https:\/\/github\.com\/acme\/web\/pull\/31/,
    );
  });

  it('refuses an issue that is no sub-order: an order, or an issue Foedrum never split out', () => {
    append(split);
    assert.match(refusal([136]), /#136 is no sub-order of a split order/);
    assert.match(refusal([999]), /#999 is no sub-order of a split order/);
  });

  it("refuses a sub-order its order's latest breakdown left out", () => {
    append([
      ...split,
      eventBuilders['batch.ordered']({ batchId: '136-2', order: { issue: 136 }, routeBy }),
      eventBuilders['order.decomposed']({
        batchId: '136-2',
        subOrders: [
          { issue: 144, repo: web },
          { issue: 145, repo: web },
        ],
        dependencies: [],
      }),
    ]);
    assert.match(refusal([147]), /#147 was left out of its order's latest breakdown/);
  });

  it('refuses a sub-order whose latest batch is ordered and not ended, with the line that ends it', () => {
    append([...split, ordered147]);
    assert.match(refusal([147]), /#147 has a live batch .*: end it first: foedrum cancel 147/);
  });

  it('refuses a sub-order on tap whose pull request is still open: it could still merge', () => {
    append([...split, ...openedFor147]);
    assert.match(refusal([147]), /#147 has a live batch .*: end it first: foedrum cancel 147/);
  });

  it("refuses a pull request outside the sub-order's repository", () => {
    append(split);
    const other = 'https://github.com/acme/lib/pull/9';
    assert.match(refusal([144], other), /acme\/lib.*not in #144's repository acme\/web/);
    // The repository is compared as GitHub does, in any case.
    assert.equal(merged([144], 'https://github.com/Acme/Web/pull/1489').kind, 'accepted');
  });

  it("refuses a person's entry, which has no pull request in the order's end (ADR 1266)", () => {
    append([
      eventBuilders['batch.ordered']({ batchId: '150-1', order: { issue: 150 }, routeBy }),
      eventBuilders['order.decomposed']({
        batchId: '150-1',
        subOrders: [{ issue: 151, repo: web, touches: ['.claude/rules/house.md'] }],
        dependencies: [],
      }),
    ]);
    assert.match(refusal([151]), /#151 is a person's entry/);
  });

  it('refuses a sub-order named twice', () => {
    append(split);
    assert.match(refusal([144, 144]), /#144 is named twice/);
  });

  it('records nothing for any sub-order when one of them is refused', () => {
    append(split);
    // #148 is in acme/lib, the pull request in acme/web.
    assert.match(refusal([144, 148]), /#148/);
    assert.deepEqual(mergedOf(state(), 144), []);
  });

  it('keeps the record through a later breakdown that lists the sub-order again', () => {
    append(split);
    merged([144]);
    append([
      eventBuilders['batch.ordered']({ batchId: '136-2', order: { issue: 136 }, routeBy }),
      eventBuilders['order.decomposed']({
        batchId: '136-2',
        subOrders: [
          { issue: 144, repo: web },
          { issue: 145, repo: web },
        ],
        dependencies: [{ subOrder: 145, blockedBy: 144, kind: 'code' }],
      }),
    ]);
    assert.deepEqual(mergedOf(state(), 144), [byHand]);
    assert.equal(state().subOrders.get(144)?.merged?.closeOn, '136-1');
  });

  it("records it under the order's latest batch, which a later breakdown made", () => {
    append([
      ...split,
      eventBuilders['batch.ordered']({ batchId: '136-2', order: { issue: 136 }, routeBy }),
      eventBuilders['order.decomposed']({
        batchId: '136-2',
        subOrders: [{ issue: 144, repo: web }],
        dependencies: [],
      }),
    ]);
    merged([144]);
    const [record] = events().filter(({ type }) => type === 'sub_order.merged');
    assert.equal(record?.type === 'sub_order.merged' && record.batchId, '136-2');
    assert.equal(state().subOrders.get(144)?.merged?.closeOn, '136-2');
  });

  it("is forgotten when the store forgets its order's batches, and the log folds again (ADR 0383)", () => {
    append(split);
    merged([144]);
    store.forget(['136-1', '144-1']);
    assert.deepEqual(
      events().filter(({ type }) => type === 'sub_order.merged'),
      [],
    );
    assert.doesNotThrow(() => state());
    log = createCommandLog({ store, recipes: fakeRecipes({}) });
    assert.equal(log.state().subOrders.has(144), false);
  });

  it('folds an old log with no record as before: nothing is merged by hand (regression test)', () => {
    append(split);
    assert.equal(state().subOrders.get(144)?.merged, undefined);
    assert.deepEqual(mergedOf(state(), 144), []);
  });
});

describe('the fold of sub_order.merged (ADR 1496)', () => {
  it('keeps the pull request, who and from where, and the order batch whose effects close it', () => {
    const state = fold([...split, subOrderMerged(144, byHand, '136-1')]);
    assert.deepEqual(state.subOrders.get(144)?.merged, {
      pullRequest: byHand,
      by: 'ada',
      via: 'terminal',
      closeOn: '136-1',
    });
    assert.ok(state.merges.has(byHand));
  });

  it('refuses a second record of one sub-order, and a record of what is no sub-order', () => {
    assert.throws(
      () =>
        fold([
          ...split,
          subOrderMerged(144, byHand, '136-1'),
          subOrderMerged(144, byHand, '136-1'),
        ]),
      InvalidLogError,
    );
    assert.throws(() => fold([...split, subOrderMerged(999, byHand, '136-1')]), InvalidLogError);
  });

  it('refuses a record of a sub-order recorded dropped, and says why (ADR 1570)', () => {
    assert.throws(
      () =>
        fold([
          ...split,
          subOrderDropped(147, 'not built after all', '136-1'),
          subOrderMerged(147, byHand, '136-1'),
        ]),
      (error) =>
        error instanceof InvalidLogError &&
        error.eventType === 'sub_order.merged' &&
        /sub-order 147\b.*dropped/.test(error.reason),
    );
  });

  it('still folds a record of another sub-order after one was dropped (regression test)', () => {
    const state = fold([
      ...split,
      subOrderDropped(148, 'not built after all', '136-1'),
      subOrderMerged(147, byHand, '136-1'),
    ]);
    assert.equal(state.subOrders.get(147)?.merged?.pullRequest, byHand);
    assert.equal(state.subOrders.get(148)?.merged, undefined);
  });

  it('keeps the first position of a pull request recorded for a second sub-order (ADR 0216)', () => {
    const first = fold([...split, subOrderMerged(144, byHand, '136-1')]);
    const second = fold([
      ...split,
      subOrderMerged(144, byHand, '136-1'),
      eventBuilders['release.observed']({ repo: web, package: 'web', version: 'v2.0.0' }),
      subOrderMerged(147, byHand, '136-1'),
    ]);
    assert.equal(second.merges.get(byHand), first.merges.get(byHand));
  });

  it("refuses a record under a batch that is not its order's", () => {
    assert.throws(() => fold([...split, subOrderMerged(144, byHand, '144-1')]), InvalidLogError);
    assert.doesNotThrow(() => fold([...split, subOrderMerged(144, byHand, '136-1')]));
  });
});
