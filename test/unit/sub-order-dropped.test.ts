// `foedrum drop` in the engine: a person records that sub-orders are not built. decide
// records one event per sub-order, or none when one is refused, and from then on the sub-order no
// longer keeps its order open or gets ordered, while what depends on it stays held. Recorded events
// through the command log on an in-memory store.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold, InvalidLogError } from '../../src/engine/fold.ts';
import { openOrders } from '../../src/engine/limits.ts';
import { pullRequestKey } from '../../src/engine/pull-request.ts';
import { hasSubOrdersLeft } from '../../src/engine/ranks.ts';
import { mergedOf, readySubOrders } from '../../src/engine/ready-set.ts';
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
const cancelled = (batchId: string): Event =>
  eventBuilders['batch.cancelled']({
    batchId,
    by: 'ada',
    via: 'terminal',
    at: '2026-12-06T11:00:00.000Z',
  });
const opened = (batchId: string, url: string): Event[] => [
  eventBuilders['effect.applied']({ key: effectKey.encode(pullRequestKey(batchId)), result: url }),
  eventBuilders['batch.on_tap']({ batchId, pullRequests: [url] }),
];
const ended = (batchId: string, pullRequest: string, state: 'merged' | 'closed'): Event =>
  eventBuilders['pull_request.ended']({
    batchId,
    pullRequest,
    state,
  });
/**
 * Order #136, planned by batch 136-1, split into #144 (its batch 144-1 was cancelled), #145 blocked
 * by #148's code, #146 blocked by #148's release, #147, all in acme/web, and #148 in acme/lib.
 */
const split: Event[] = [
  ordered('136-1', 136),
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
      { subOrder: 145, blockedBy: 148, kind: 'code' },
      { subOrder: 146, blockedBy: 148, kind: 'release' },
    ],
  }),
  eventBuilders['batch.on_tap']({ batchId: '136-1', pullRequests: [] }),
  ordered('144-1', 144, '136-1'),
  cancelled('144-1'),
];
/** A second breakdown of order #136 that lists #148 again, with #145 waiting for it. */
const again: Event[] = [
  ordered('136-2', 136),
  eventBuilders['order.decomposed']({
    batchId: '136-2',
    subOrders: [
      { issue: 145, repo: web },
      { issue: 148, repo: lib },
    ],
    dependencies: [{ subOrder: 145, blockedBy: 148, kind: 'code' }],
  }),
];

describe('foedrum drop in the engine (ADR 1570)', () => {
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
  const dropped = (subOrders: readonly number[], reason = why) =>
    log.issue({ kind: 'drop', subOrders, reason, by: 'ada', via: 'terminal' }, now);
  /** The reason `drop` was refused with; it fails the test when it was accepted. */
  const refusal = (subOrders: readonly number[], reason = why): string => {
    const before = events().length;
    const decision = dropped(subOrders, reason);
    assert.equal(decision.kind, 'refused', JSON.stringify(decision));
    assert.equal(events().length, before, 'nothing is recorded');
    return decision.kind === 'refused' ? decision.reason : '';
  };
  const readyIssues = () => readySubOrders(state()).map(({ issue }) => issue);

  it('records one event per sub-order, with the reason, who and from where', () => {
    append(split);
    assert.equal(dropped([147, 148]).kind, 'accepted');
    const recorded = events().filter(({ type }) => type === 'sub_order.dropped');
    assert.deepEqual(
      recorded.map((event) => ({ ...event, at: '' })),
      [
        { ...subOrderDropped(147, why, '136-1'), at: '' },
        { ...subOrderDropped(148, why, '136-1'), at: '' },
      ],
    );
    assert.equal(recorded[0]?.type === 'sub_order.dropped' && recorded[0].at, now.toISOString());
  });

  it('accepts a sub-order whose latest batch a person cancelled', () => {
    append(split);
    assert.equal(dropped([144]).kind, 'accepted');
  });

  it('accepts a sub-order whose latest batch is on tap with its pull request closed', () => {
    append([
      ...split,
      ordered('147-1', 147, '136-1'),
      ...opened('147-1', batchPull),
      ended('147-1', batchPull, 'closed'),
    ]);
    assert.equal(dropped([147]).kind, 'accepted');
  });

  it('refuses a second record of the same sub-order: the command typed twice', () => {
    append(split);
    assert.equal(dropped([148]).kind, 'accepted');
    assert.match(refusal([148], 'another reason'), /#148 already dropped/);
    assert.equal(events().filter(({ type }) => type === 'sub_order.dropped').length, 1);
  });

  it('still refuses the second record after a restart, on a command log opened again', () => {
    append(split);
    dropped([148]);
    log = createCommandLog({ store, recipes: fakeRecipes({}) });
    assert.match(refusal([148]), /#148 already dropped/);
    assert.equal(state().subOrders.get(148)?.dropped?.reason, why);
  });

  it('refuses a sub-order that merged in a pull request of one of its batches', () => {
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

  it('refuses a sub-order a person recorded merged', () => {
    append([...split, subOrderMerged(147, byHand, '136-1')]);
    assert.match(
      refusal([147]),
      /#147 already merged in https:\/\/github\.com\/acme\/web\/pull\/1489/,
    );
  });

  it('refuses an issue that is no sub-order: an order, or an issue Foedrum never split out', () => {
    append(split);
    assert.match(refusal([136]), /#136 is no sub-order of a split order/);
    assert.match(refusal([999]), /#999 is no sub-order of a split order/);
  });

  it("refuses a sub-order its order's latest breakdown left out, and accepts one it lists again", () => {
    append([...split, ...again]);
    assert.match(refusal([147]), /#147 was left out of its order's latest breakdown/);
    assert.equal(dropped([148]).kind, 'accepted');
  });

  it("refuses a person's entry, which has no pull request in the order's end (ADR 1266)", () => {
    append([
      ordered('150-1', 150),
      eventBuilders['order.decomposed']({
        batchId: '150-1',
        subOrders: [
          { issue: 151, repo: web, touches: ['.claude/rules/house.md'] },
          { issue: 152, repo: web },
        ],
        dependencies: [],
      }),
    ]);
    assert.match(refusal([151]), /#151 is a person's entry/);
    assert.equal(dropped([152]).kind, 'accepted');
  });

  it('refuses a sub-order whose latest batch is ordered and not ended, with the line that ends it', () => {
    append([...split, ordered('147-1', 147, '136-1')]);
    assert.match(refusal([147]), /#147 has a live batch .*: end it first: foedrum cancel 147/);
  });

  it('refuses a sub-order on tap whose pull request is still open: it could still merge', () => {
    append([...split, ordered('147-1', 147, '136-1'), ...opened('147-1', batchPull)]);
    assert.match(refusal([147]), /#147 has a live batch .*: end it first: foedrum cancel 147/);
  });

  it('refuses a command with no reason, or one of white space only', () => {
    append(split);
    assert.match(refusal([148], ''), /reason/);
    assert.match(refusal([148], '   '), /reason/);
  });

  it('refuses a sub-order named twice', () => {
    append(split);
    assert.match(refusal([148, 148]), /#148 is named twice/);
  });

  it('records nothing for any sub-order when one of them is refused', () => {
    append(split);
    assert.equal(dropped([148]).kind, 'accepted');
    // #147 could take the record; #148 was dropped already.
    assert.match(refusal([147, 148]), /#148 already dropped/);
    assert.equal(state().subOrders.get(147)?.dropped, undefined);
    assert.equal(
      events().filter(({ type }) => type === 'sub_order.dropped').length,
      1,
      'only the first record stands',
    );
  });

  it('records nothing for the sub-orders named before a refused one', () => {
    append([...split, ordered('147-1', 147, '136-1')]);
    assert.match(refusal([148, 147]), /#147 has a live batch/);
    assert.equal(state().subOrders.get(148)?.dropped, undefined);
  });

  it('never orders the dropped sub-order, and orders the others as before', () => {
    append(split);
    assert.ok(readyIssues().includes(148), 'ready before');
    assert.ok(readyIssues().includes(147), 'ready before');
    assert.equal(dropped([148]).kind, 'accepted');
    assert.ok(!readyIssues().includes(148), 'never ordered after');
    assert.ok(readyIssues().includes(147), 'its sibling is still ordered');
  });

  it("keeps the release dependant of the dropped sub-order held, as what it needed was not built, and leaves its code dependant to the Brewery issue's link", () => {
    append([
      ...split,
      eventBuilders['release.observed']({ repo: lib, package: 'lib', version: 'v1.0.0' }),
    ]);
    assert.equal(dropped([148]).kind, 'accepted');
    assert.deepEqual(mergedOf(state(), 148), []);
    assert.ok(readyIssues().includes(145), 'the code dependant is the link the intake reads');
    assert.ok(!readyIssues().includes(146), 'the release dependant is held');
    // A release recorded after the drop holds no merge of #148, so it readies nothing.
    append([eventBuilders['release.observed']({ repo: lib, package: 'lib', version: 'v1.1.0' })]);
    assert.ok(readyIssues().includes(145), 'the code dependant is still the link the intake reads');
    assert.ok(!readyIssues().includes(146), 'the release dependant is still held');
  });

  it('records it under the order’s latest batch, which a later breakdown made', () => {
    append([
      ...split,
      ordered('136-2', 136),
      eventBuilders['order.decomposed']({
        batchId: '136-2',
        subOrders: [{ issue: 148, repo: lib }],
        dependencies: [],
      }),
    ]);
    dropped([148]);
    const [record] = events().filter(({ type }) => type === 'sub_order.dropped');
    assert.equal(record?.type === 'sub_order.dropped' && record.batchId, '136-2');
    assert.equal(state().subOrders.get(148)?.dropped?.closeOn, '136-2');
  });

  it('keeps the record through a later breakdown that lists the sub-order again, and its code dependant ready', () => {
    append(split);
    dropped([148]);
    append(again);
    const record = state().subOrders.get(148)?.dropped;
    assert.deepEqual(record, { reason: why, by: 'ada', via: 'terminal', closeOn: '136-1' });
    assert.ok(!readyIssues().includes(148), 'still never ordered');
    assert.ok(readyIssues().includes(145), 'its code dependant is still the link the intake reads');
    assert.match(refusal([148]), /#148 already dropped/);
  });

  it('is forgotten when the store forgets its order’s batches, and the log folds again (ADR 0383)', () => {
    append(split);
    dropped([148]);
    store.forget(['136-1', '144-1']);
    assert.deepEqual(
      events().filter(({ type }) => type === 'sub_order.dropped'),
      [],
    );
    assert.doesNotThrow(() => state());
    log = createCommandLog({ store, recipes: fakeRecipes({}) });
    assert.equal(log.state().subOrders.has(148), false);
  });

  it("folds a log with no record as nothing dropped: the sub-orders but the release dependant are ready, the code dependant left to its Brewery issue's link", () => {
    append(split);
    assert.equal(state().subOrders.get(148)?.dropped, undefined);
    assert.ok(readyIssues().includes(148));
    assert.ok(readyIssues().includes(145));
    assert.ok(!readyIssues().includes(146));
  });
});

describe('the open-order slot of an order with a sub-order dropped (ADR 1570)', () => {
  /** Order #136 on tap: #147 merged, #148 has no batch. */
  const open: Event[] = [
    ordered('136-1', 136),
    eventBuilders['order.decomposed']({
      batchId: '136-1',
      subOrders: [
        { issue: 147, repo: web },
        { issue: 148, repo: lib },
      ],
      dependencies: [],
    }),
    eventBuilders['batch.on_tap']({ batchId: '136-1', pullRequests: [] }),
    ordered('147-1', 147, '136-1'),
    ...opened('147-1', batchPull),
    ended('147-1', batchPull, 'merged'),
  ];

  /** A person paused and continued every order: #136 keeps its place while a part can start. */
  const continued: Event[] = [
    eventBuilders['order.paused']({}),
    eventBuilders['order.continued']({}),
  ];

  it('holds no slot while a sub-order has no batch yet', () => {
    const folded = fold(open);
    assert.equal(hasSubOrdersLeft(folded, { issue: 136 }), true);
    assert.deepEqual([...openOrders(folded).keys()], []);
  });

  it('frees the slot of a continued order once the sub-order with no batch is dropped', () => {
    const folded = fold([...open, ...continued, subOrderDropped(148, why, '136-1')]);
    assert.deepEqual([...openOrders(folded).keys()], []);
    assert.equal(hasSubOrdersLeft(folded, { issue: 136 }), false);
  });

  it('keeps the slot of a continued order while another sub-order with no batch is left', () => {
    const folded = fold([
      ...open.slice(0, 1),
      eventBuilders['order.decomposed']({
        batchId: '136-1',
        subOrders: [
          { issue: 147, repo: web },
          { issue: 148, repo: lib },
          { issue: 149, repo: lib },
        ],
        dependencies: [],
      }),
      ...open.slice(2),
      ...continued,
      subOrderDropped(148, why, '136-1'),
    ]);
    assert.deepEqual([...openOrders(folded).keys()], ['#136']);
  });
});

describe('the fold of sub_order.dropped (ADR 1570)', () => {
  it('keeps the reason, who and from where, and the order batch whose effects close it', () => {
    const state = fold([...split, subOrderDropped(148, why, '136-1')]);
    assert.deepEqual(state.subOrders.get(148)?.dropped, {
      reason: why,
      by: 'ada',
      via: 'terminal',
      closeOn: '136-1',
    });
  });

  it('counts no pull request as merged, and no merge for the releases after it', () => {
    const before = fold(split);
    const state = fold([...split, subOrderDropped(148, why, '136-1')]);
    assert.deepEqual(mergedOf(state, 148), []);
    assert.deepEqual([...state.merges], [...before.merges]);
    assert.equal(state.subOrders.get(148)?.merged, undefined);
  });

  it('refuses a second record of one sub-order, and a record of what is no sub-order', () => {
    assert.throws(
      () =>
        fold([
          ...split,
          subOrderDropped(148, why, '136-1'),
          subOrderDropped(148, 'again', '136-1'),
        ]),
      InvalidLogError,
    );
    assert.throws(() => fold([...split, subOrderDropped(999, why, '136-1')]), InvalidLogError);
  });

  it('refuses a record of a sub-order recorded merged', () => {
    assert.throws(
      () =>
        fold([...split, subOrderMerged(147, byHand, '136-1'), subOrderDropped(147, why, '136-1')]),
      InvalidLogError,
    );
  });

  it('refuses a record under a batch that is not its order’s', () => {
    assert.throws(() => fold([...split, subOrderDropped(148, why, '144-1')]), InvalidLogError);
    assert.doesNotThrow(() => fold([...split, subOrderDropped(148, why, '136-1')]));
  });
});
