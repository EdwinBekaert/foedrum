// The target issue of a claimed order that was split into sub-orders (ADR 1717, amending ADR 0545):
// no sub-order's pull request closes it, so the release of the claim closes it once every
// sub-order merged, through the ledger, with one comment naming the merged pull requests. An order
// with a sub-order dropped, cancelled or not built leaves it open for a person. Recorded events in a
// store, a driver and a fake GitHub, no network.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { claimEffects } from '../../src/engine/claim-effects.ts';
import { openDriver } from '../../src/engine/driver.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Claimant } from '../../src/engine/issue-claims.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { eventBuilders } from '../helpers/events.ts';
import { type FakeGitHub, fakeGitHub } from '../helpers/fake-github.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipes } from '../helpers/fake-recipes.ts';
import { subOrderDropped } from '../helpers/sub-order-dropped.ts';

const repo = 'acme/web';
const alice: Claimant = { brewery: 'alice/brewery', login: 'alice' };
const now = new Date('2026-12-09T09:00:00.000Z');
const routeBy = '2026-12-09T10:00:00.000Z';
const why = 'measured again first';
const pull = (n: number): string => `https://github.com/acme/api/pull/${n}`;

/** Batch web-7 brews acme/web#7, whose order is the Brewery issue 40, split into #41 and #42. */
const split: Event[] = [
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
/** Sub-order #n's batch, ordered, its pull request opened and merged. */
const merged = (n: number, pullRequest: string): Event[] => [
  eventBuilders['batch.ordered']({
    batchId: `${n}-1`,
    order: { issue: n },
    routeBy,
    parentBatchId: 'web-7',
  }),
  eventBuilders['batch.on_tap']({ batchId: `${n}-1`, pullRequests: [pullRequest] }),
  eventBuilders['pull_request.ended']({
    batchId: `${n}-1`,
    pullRequest,
    state: 'merged',
  }),
];
const ordered42: Event = eventBuilders['batch.ordered']({
  batchId: '42-1',
  order: { issue: 42 },
  routeBy,
  parentBatchId: 'web-7',
});
const allMerged: Event[] = [...merged(41, pull(5)), ...merged(42, pull(6))];

describe('the target issue of a claimed order split into sub-orders (ADR 1717)', () => {
  let store: EventStore;
  let github: FakeGitHub;
  let notices: unknown[];
  const closers: (() => void)[] = [];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    github = fakeGitHub();
    github.setRef(
      repo,
      7,
      JSON.stringify({ brewery: alice.brewery, issue: 7, claimedAt: routeBy }),
    );
    notices = [];
  });
  afterEach(() => {
    for (const close of closers.splice(0)) close();
    store.close();
  });

  /** Records `events` in the store, as the intake and the commands did. */
  const record = (...events: Event[]): void => {
    store.withTransaction((tx) => {
      for (const event of events) tx.append(event);
    });
  };
  /** A driver that applies the claim effects of batch web-7 over the fake GitHub. */
  const driver = async () => {
    const opened = await openDriver({
      store,
      runner: { start: () => assert.fail('no attempt starts'), progress: () => undefined },
      recipes: fakeRecipes({}),
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      effects: claimEffects({
        claimant: alice,
        marks: github.marks(alice.login),
        claims: github.host,
        intakeLabel: () => 'foedrum:brew',
      }),
      report: (notice) => notices.push(notice),
    });
    closers.push(() => opened.close());
    return opened;
  };
  const target = () => github.issue(repo, 7);
  const brewery = () => github.issue(alice.brewery, 40);
  const ledger = (effect: string) => store.findEffect({ batchId: 'web-7', effect });

  it('closes the target issue once every sub-order merged, with one comment naming their pull requests', async () => {
    record(...split, ...allMerged);
    await (await driver()).tick();
    assert.equal(target().state, 'closed');
    assert.deepStrictEqual(ledger('release.target'), { result: null });
    assert.equal(target().comments.length, 1);
    const [comment] = target().comments;
    assert.match(comment?.body ?? '', /released its claim/);
    assert.ok(comment?.body.includes(pull(5)), comment?.body);
    assert.ok(comment?.body.includes(pull(6)), comment?.body);
    assert.equal(github.refs.has(`${repo}#7`), false, 'the claim ref is released with it');
    assert.deepStrictEqual(notices, []);
  });

  it('closes the target issue after the Brewery issue, and the claim ref comes last', async () => {
    record(...split, ...allMerged);
    const closed: string[] = [];
    const marks = github.marks(alice.login);
    const effects = claimEffects({
      claimant: alice,
      marks: {
        ...marks,
        setIssueState: async (closedRepo, closedIssue, state, signal) => {
          closed.push(`${closedRepo}#${closedIssue}`);
          await marks.setIssueState(closedRepo, closedIssue, state, signal);
        },
      },
      claims: github.host,
      intakeLabel: () => 'foedrum:brew',
    });
    const keys = effects.due(fold(store.eventsAfter(0).map(({ event }) => event)), 'web-7');
    assert.deepStrictEqual(
      keys.map(({ effect }) => effect),
      ['release.label', 'release.comment', 'release.order', 'release.target', 'release.ref'],
    );
    for (const key of keys) await effects.target.apply(effectKey.encode(key));
    assert.deepStrictEqual(closed, [`${alice.brewery}#40`, `${repo}#7`]);
  });

  it('closes it once: a later pass and a restarted driver ask the code host nothing more', async () => {
    record(...split, ...allMerged);
    const first = await driver();
    await first.tick();
    assert.equal(target().state, 'closed');
    const calls = new Map(github.calls);
    await first.tick();
    await (await driver()).tick();
    assert.deepStrictEqual(github.calls, calls);
    assert.equal(target().comments.length, 1);
  });

  it('does not close it again when a person reopened it after the close', async () => {
    record(...split, ...allMerged);
    await (await driver()).tick();
    assert.equal(target().state, 'closed');
    target().state = 'open';
    await (await driver()).tick();
    assert.equal(target().state, 'open');
    assert.equal(target().comments.length, 1);
  });

  it('records the close without closing again when a person closed the target issue already', async () => {
    record(...split, ...allMerged);
    target().state = 'closed';
    await (await driver()).tick();
    assert.deepStrictEqual(ledger('release.target'), { result: null });
    // Only the Brewery issue was closed by the release.
    assert.equal(github.calls.get('setIssueState'), 1);
    assert.equal(brewery().state, 'closed');
  });

  it('releases the claim all the same when a person deleted the target issue', async () => {
    record(...split, ...allMerged);
    target().state = 'gone';
    await (await driver()).tick();
    assert.deepStrictEqual(ledger('release.target'), { result: 'gone' });
    assert.equal(github.refs.has(`${repo}#7`), false);
    assert.deepStrictEqual(notices, []);
  });

  it('leaves the target issue open when a sub-order was dropped, and says so in the release comment', async () => {
    record(...split, ...merged(41, pull(5)), subOrderDropped(42, why, 'web-7'));
    await (await driver()).tick();
    assert.equal(target().state ?? 'open', 'open');
    assert.equal(ledger('release.target'), undefined);
    assert.equal(target().comments.length, 1);
    assert.match(target().comments[0]?.body ?? '', /released its claim.*stays open/);
    assert.doesNotMatch(target().comments[0]?.body ?? '', /were merged/);
    assert.equal(github.refs.has(`${repo}#7`), false, 'the claim is released all the same');
  });

  // Control tests beside the red ones: what stays as it is.

  it('still closes the Brewery issue of an order with a sub-order dropped: regression test', async () => {
    record(...split, ...merged(41, pull(5)), subOrderDropped(42, why, 'web-7'));
    await (await driver()).tick();
    assert.equal(brewery().state, 'closed');
    assert.deepStrictEqual(ledger('release.order'), { result: null });
  });

  it('leaves the target issue open when every sub-order was dropped: regression test', async () => {
    record(...split, subOrderDropped(41, why, 'web-7'), subOrderDropped(42, why, 'web-7'));
    await (await driver()).tick();
    assert.equal(target().state ?? 'open', 'open');
    assert.equal(ledger('release.target'), undefined);
    assert.match(target().comments[0]?.body ?? '', /ended without a pull request/);
    assert.equal(github.refs.has(`${repo}#7`), false);
  });

  it('keeps the claim and the target issue open while a sub-order is cancelled: regression test', async () => {
    record(
      ...split,
      ...merged(41, pull(5)),
      ordered42,
      eventBuilders['batch.cancelled']({ batchId: '42-1', by: 'ann', via: 'terminal' }),
    );
    await (await driver()).tick();
    assert.equal(target().state ?? 'open', 'open');
    assert.equal(ledger('release.target'), undefined);
    assert.equal(ledger('release.comment'), undefined);
    assert.equal(github.refs.has(`${repo}#7`), true);
  });

  it('leaves the target issue of a batch with its own pull request to that pull request: regression test', async () => {
    const own = 'https://github.com/acme/web/pull/12';
    record(
      eventBuilders['batch.ordered']({ batchId: 'web-7', order: { issue: 7, repo }, routeBy }),
      eventBuilders['batch.on_tap']({ batchId: 'web-7', pullRequests: [own] }),
      eventBuilders['pull_request.ended']({ batchId: 'web-7', pullRequest: own, state: 'merged' }),
    );
    await (await driver()).tick();
    assert.equal(target().state ?? 'open', 'open');
    assert.equal(ledger('release.target'), undefined);
    assert.equal(github.refs.has(`${repo}#7`), false, 'the claim is released all the same');
  });
});
