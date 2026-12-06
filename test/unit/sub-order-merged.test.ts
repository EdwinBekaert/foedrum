// `foedrum merged` in the engine (ADR 1496): a person records that sub-orders' work merged in a
// pull request no batch of theirs opened. decide records one event per sub-order, or none when one
// is refused, and from then on the sub-order counts as merged wherever a batch's merged pull
// request counts. Recorded events through the command log on an in-memory store (ADR 0021).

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
import { fakeRecipes } from '../helpers/fake-recipes.ts';
import { subOrderMerged } from '../helpers/sub-order-merged.ts';

const web = 'acme/web';
const lib = 'acme/lib';
const routeBy = '2026-12-06T13:00:00.000Z';
const now = new Date('2026-12-06T12:00:00.000Z');
/** The pull request a person merged by hand, in acme/web. */
const byHand = 'https://github.com/acme/web/pull/1489';
const batchPull = 'https://github.com/acme/web/pull/31';

const ordered = (batchId: string, issue: number, parentBatchId?: string): Event => ({
  type: 'batch.ordered',
  batchId,
  order: { issue },
  ...(parentBatchId === undefined ? {} : { parentBatchId }),
  routeBy,
});
const cancelled = (batchId: string): Event => ({
  type: 'batch.cancelled',
  batchId,
  by: 'ada',
  via: 'terminal',
  at: '2026-12-06T11:00:00.000Z',
});
const opened = (batchId: string, url: string): Event[] => [
  { type: 'effect.applied', key: effectKey.encode(pullRequestKey(batchId)), result: url },
  { type: 'batch.on_tap', batchId, pullRequests: [url] },
];
const ended = (batchId: string, pullRequest: string, state: 'merged' | 'closed'): Event => ({
  type: 'pull_request.ended',
  batchId,
  pullRequest,
  state,
});
/**
 * Order #136, planned by batch 136-1, split into #144 (count), #145 blocked by its code, #146
 * blocked by its release, and #147, all in acme/web; #148 in acme/lib. #144's batch 144-1 was
 * cancelled.
 */
const split: Event[] = [
  ordered('136-1', 136),
  {
    type: 'order.decomposed',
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
  },
  { type: 'batch.on_tap', batchId: '136-1', pullRequests: [] },
  ordered('144-1', 144, '136-1'),
  cancelled('144-1'),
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

  it("counts the sub-order's pull request as merged, and readies its code dependant", () => {
    append(split);
    assert.ok(!readySubOrders(state()).some(({ issue }) => issue === 145), 'held before');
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
    append([...split, { type: 'release.observed', repo: web, package: 'web', version: 'v1.0.0' }]);
    merged([144]);
    assert.ok(!readySubOrders(state()).some(({ issue }) => issue === 146), 'an earlier release');
    assert.deepEqual(releaseWaits(state()), [{ repo: web, blockers: [[byHand]] }]);
    append([{ type: 'release.observed', repo: web, package: 'web', version: 'v1.1.0' }]);
    assert.ok(
      readySubOrders(state()).some(({ issue }) => issue === 146),
      'a later release',
    );
    assert.deepEqual(releaseWaits(state()), []);
  });

  it('accepts a sub-order whose latest batch was cancelled after an earlier one’s pull request closed', () => {
    append([
      ...split,
      ordered('144-2', 144, '136-1'),
      ...opened('144-2', batchPull),
      ended('144-2', batchPull, 'closed'),
      ordered('144-3', 144, '136-1'),
      cancelled('144-3'),
    ]);
    assert.equal(merged([144]).kind, 'accepted');
    assert.deepEqual(mergedOf(state(), 144), [byHand]);
  });

  it('accepts a sub-order whose latest batch is on tap with its pull request closed', () => {
    append([
      ...split,
      ordered('147-1', 147, '136-1'),
      ...opened('147-1', batchPull),
      ended('147-1', batchPull, 'closed'),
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
      ordered('147-1', 147, '136-1'),
      ...opened('147-1', batchPull),
      ended('147-1', batchPull, 'merged'),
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
      ordered('136-2', 136),
      {
        type: 'order.decomposed',
        batchId: '136-2',
        subOrders: [
          { issue: 144, repo: web },
          { issue: 145, repo: web },
        ],
        dependencies: [],
      },
    ]);
    assert.match(refusal([147]), /#147 was left out of its order's latest breakdown/);
  });

  it('refuses a sub-order whose latest batch is ordered and not ended, with the line that ends it', () => {
    append([...split, ordered('147-1', 147, '136-1')]);
    assert.match(refusal([147]), /#147 has a live batch .*: end it first: foedrum cancel 147/);
  });

  it('refuses a sub-order on tap whose pull request is still open: it could still merge', () => {
    append([...split, ordered('147-1', 147, '136-1'), ...opened('147-1', batchPull)]);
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
      ordered('150-1', 150),
      {
        type: 'order.decomposed',
        batchId: '150-1',
        subOrders: [{ issue: 151, repo: web, touches: ['.claude/rules/house.md'] }],
        dependencies: [],
      },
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
      ordered('136-2', 136),
      {
        type: 'order.decomposed',
        batchId: '136-2',
        subOrders: [
          { issue: 144, repo: web },
          { issue: 145, repo: web },
        ],
        dependencies: [{ subOrder: 145, blockedBy: 144, kind: 'code' }],
      },
    ]);
    assert.deepEqual(mergedOf(state(), 144), [byHand]);
    assert.equal(state().subOrders.get(144)?.merged?.closeOn, '136-1');
  });

  it("records it under the order's latest batch, which a later breakdown made", () => {
    append([
      ...split,
      ordered('136-2', 136),
      {
        type: 'order.decomposed',
        batchId: '136-2',
        subOrders: [{ issue: 144, repo: web }],
        dependencies: [],
      },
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

  it('keeps the first position of a pull request recorded for a second sub-order (ADR 0216)', () => {
    const first = fold([...split, subOrderMerged(144, byHand, '136-1')]);
    const second = fold([
      ...split,
      subOrderMerged(144, byHand, '136-1'),
      { type: 'release.observed', repo: web, package: 'web', version: 'v2.0.0' },
      subOrderMerged(147, byHand, '136-1'),
    ]);
    assert.equal(second.merges.get(byHand), first.merges.get(byHand));
  });

  it("refuses a record under a batch that is not its order's", () => {
    assert.throws(() => fold([...split, subOrderMerged(144, byHand, '144-1')]), InvalidLogError);
    assert.doesNotThrow(() => fold([...split, subOrderMerged(144, byHand, '136-1')]));
  });
});
