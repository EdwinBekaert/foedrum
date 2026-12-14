// The gate before each attempt of a claimed order that reads its issue (ADR 0368): the driver asks the
// secret scan about the parts of the issue, after the check of what changed, records what passes and
// parks the batch Stuck on `sanitize` for what looks like a secret, with the answers continue, keep and
// stop. An in-memory store, a runner the test ends by hand and a fake gate; no GitHub, no git.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { AttemptRef } from '../../src/engine/attempt-key.ts';
import { attemptKey } from '../../src/engine/attempt-key.ts';
import type { AttemptEnd, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { type Driver, type DriverOptions, openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { ORDER_CHANGED_QUESTION, type OrderCheck } from '../../src/engine/order-changes.ts';
import { ORDER_SECRET_QUESTION, type OrderSecretGate } from '../../src/engine/order-secrets.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { CheckedPart } from '../../src/schemas/events.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import {
  checkedAt,
  checkedEvent,
  commentPart,
  finding,
  issuePart,
  minute,
} from '../helpers/order-secrets.ts';

const t0 = new Date('2026-11-10T12:00:00.000Z');
const recipes = fakeRecipes({
  pint: fakeRecipe({ steps: ['plan', 'implement'] }),
  ale: fakeRecipe({ steps: ['open'], actions: { open: 'openPullRequest' }, pullRequests: [] }),
  'mash-in': fakeRecipe({ steps: ['ask'], chooses: ['ask'] }),
});
const batchId = 'app-7';
const by = { by: 'maintainer', via: 'terminal' } as const;
const plan = (attempt = 1): AttemptRef => ({ batchId, stepId: 'plan', attempt });
/** The steps of the attempts that started, whatever their numbers: an answer schedules a new one. */
const steps = (started: readonly AttemptRef[]): string[] => started.map(({ stepId }) => stepId);

/** A runner whose attempts run until the test ends them. */
const handRunner = () => {
  const running = new Map<string, (end: AttemptEnd) => void>();
  const started: AttemptRef[] = [];
  const runner: BrewerRunner = {
    start: ({ ref }) => {
      started.push(ref);
      const ended = new Promise<AttemptEnd>((resolve) => {
        running.set(attemptKey.encode(ref), resolve);
      });
      return { ended, stop: () => {} };
    },
    progress: (ref) =>
      running.has(attemptKey.encode(ref))
        ? { lastProgressAt: t0, turnsWithoutProgress: 0 }
        : undefined,
  };
  const succeeded: Ending = {
    kind: 'succeeded',
    output: { status: 'done', summary: 'Done', assumptions: [] },
  };
  const end = (ref: AttemptRef, ending: Ending = succeeded): void => {
    const resolve = running.get(attemptKey.encode(ref));
    assert.ok(resolve, `${attemptKey.encode(ref)} runs`);
    running.delete(attemptKey.encode(ref));
    resolve({ ending });
  };
  return { runner, started, end };
};

/** What a part of the fake issue is: its time, and whether it holds a hit. */
interface FakePart {
  comment?: number;
  at: string;
  hit: boolean;
}

describe('the secret scan before each attempt of a claimed order (#1727)', () => {
  let store: EventStore;
  let log: CommandLog;
  let parts: FakePart[];
  let calls: { batchId: string; checked: readonly CheckedPart[] }[];
  const drivers: Driver[] = [];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
    parts = [{ at: minute(1), hit: false }];
    calls = [];
    // The intake's claim of acme/app#7, routed to pint: plan#1 is scheduled.
    const order = { kind: 'order', batchId, order: { issue: 7, repo: 'acme/app' } } as const;
    assert.equal(log.issue(order, t0).kind, 'accepted');
    const route = {
      kind: 'route',
      batchId,
      recipe: 'pint',
      reason: 'label',
      source: 'label',
    } as const;
    assert.equal(log.issue(route, t0).kind, 'accepted');
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
  });

  /** A gate over `parts`: a part with a hit is found unless it was checked at its last change. */
  const gate: OrderSecretGate = async (batch, checked) => {
    calls.push({ batchId: batch.id, checked });
    const made = parts.map(({ comment, at, hit }) => ({
      part: comment === undefined ? issuePart : commentPart(comment),
      at,
      hit,
    }));
    const todo = made.filter(
      ({ part, at }) =>
        !checked.some(
          (each) =>
            JSON.stringify(each.part) === JSON.stringify(part) &&
            Date.parse(each.at) >= Date.parse(at),
        ),
    );
    const hits = todo.filter(({ hit }) => hit);
    if (hits.length > 0) {
      return {
        kind: 'found',
        found: hits.map(({ part, at }) => finding(part, 3, 'GitHub token', at, 'mallory')),
        more: 0,
      };
    }
    return { kind: 'clear', checked: todo.map(({ part, at }) => checkedAt(part, at)) };
  };

  const open = async (runner: BrewerRunner, more: Partial<DriverOptions> = {}) => {
    const driver = await openDriver({
      store,
      runner,
      recipes,
      clock: () => t0,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      orderSecrets: gate,
      ...more,
    });
    drivers.push(driver);
    return driver;
  };
  const lane = (driver: Driver, id = batchId) => driver.state().batches.get(id)?.lane;
  const events = () => store.eventsAfter(0).map(({ event }) => event);
  const stuckReason = (driver: Driver) => {
    const found = lane(driver);
    assert.ok(found?.kind === 'stuck', `${found?.kind}`);
    return found.reason;
  };
  const answer = (word: string, q = ORDER_SECRET_QUESTION) =>
    log.issue({ kind: 'answer', batchId, ...by, answers: [{ q, answer: word }] }, t0).kind;

  it('starts the attempt of a clean issue, and records each part with the time it passed', async () => {
    parts = [
      { at: minute(1), hit: false },
      { comment: 501, at: minute(4), hit: false },
    ];
    const { runner, started } = handRunner();
    await (await open(runner)).tick();
    assert.deepStrictEqual(started, [plan()]);
    assert.deepStrictEqual(
      events().filter(({ type }) => type === 'order.checked'),
      [
        checkedEvent(batchId, [
          checkedAt(issuePart, minute(1)),
          checkedAt(commentPart(501), minute(4)),
        ]),
      ],
    );
  });

  it('parks the batch Stuck on sanitize when a part holds what looks like a secret, and starts nothing', async () => {
    parts = [
      { at: minute(1), hit: false },
      { comment: 501, at: minute(4), hit: true },
    ];
    const { runner, started } = handRunner();
    const driver = await open(runner);
    await driver.tick();
    assert.deepStrictEqual(started, []);
    assert.deepStrictEqual(stuckReason(driver), {
      kind: 'sanitize',
      stepId: 'plan',
      found: [finding(commentPart(501), 3, 'GitHub token', minute(4), 'mallory')],
      more: 0,
    });
    const stuck = lane(driver);
    assert.deepStrictEqual(stuck?.kind === 'stuck' ? stuck.options : [], ['answer', 'cancel']);
    assert.deepStrictEqual(
      events().filter(({ type }) => ['step.started', 'order.checked'].includes(type)),
      [],
    );
  });

  it("spends no attempt on the check: the attempt waits, scheduled, for the engineer's answer", async () => {
    parts = [{ at: minute(1), hit: true }];
    const { runner } = handRunner();
    const driver = await open(runner);
    await driver.tick();
    const attempts = driver.state().batches.get(batchId)?.steps.get('plan')?.attempts;
    assert.deepStrictEqual(
      [...(attempts?.values() ?? [])].map(({ attempt, phase }) => [attempt, phase]),
      [[1, 'scheduled']],
    );
  });

  it('an issue that changed still asks the engineer first, and nothing is scanned before the answer (regression test)', async () => {
    parts = [{ at: minute(1), hit: true }];
    const orderCheck: OrderCheck = async () => ({
      changes: [{ what: 'body', by: 'stranger', at: minute(9) }],
      more: 0,
      upTo: minute(9),
    });
    const { runner, started } = handRunner();
    const driver = await open(runner, { orderCheck });
    await driver.tick();
    assert.deepStrictEqual(started, []);
    assert.equal(stuckReason(driver).kind, 'order_changed');
    assert.deepStrictEqual(calls, []);
  });

  it('a continue at the changed-issue stop leads to the scan of what changed before the next attempt', async () => {
    let changed = true;
    const orderCheck: OrderCheck = async () =>
      changed
        ? { changes: [{ what: 'body', by: 'stranger', at: minute(9) }], more: 0, upTo: minute(9) }
        : undefined;
    const { runner, started } = handRunner();
    const driver = await open(runner, { orderCheck });
    await driver.tick();
    assert.equal(stuckReason(driver).kind, 'order_changed');
    // The body was edited, and the edit holds a token.
    parts = [{ at: minute(9), hit: true }];
    changed = false;
    const accepted = log.issue(
      {
        kind: 'answer',
        batchId,
        ...by,
        answers: [{ q: ORDER_CHANGED_QUESTION, answer: 'continue' }],
      },
      t0,
    ).kind;
    assert.equal(accepted, 'accepted');
    await driver.tick();
    assert.deepStrictEqual(started, []);
    assert.equal(calls.length, 1);
    assert.equal(stuckReason(driver).kind, 'sanitize');
  });

  it('scans before each attempt of the batch: the next step, and the retry of a failed one', async () => {
    const { runner, started, end } = handRunner();
    const driver = await open(runner);
    await driver.tick();
    end(plan(), { kind: 'failed', retryable: true, reason: 'no' });
    await driver.tick();
    await driver.tick();
    assert.deepStrictEqual(started, [plan(1), plan(2)]);
    end(plan(2));
    await driver.tick();
    await driver.tick();
    assert.deepStrictEqual(started, [
      plan(1),
      plan(2),
      { batchId, stepId: 'implement', attempt: 1 },
    ]);
    assert.equal(calls.length, 3);
  });

  it("gives the gate what the issue's earlier orders passed, so a second order checks only what changed", async () => {
    const earlier = [checkedAt(issuePart, minute(1))];
    assert.equal(
      log.issue({ kind: 'record', event: checkedEvent(batchId, earlier) }, t0).kind,
      'accepted',
    );
    const { runner, started } = handRunner();
    await (await open(runner)).tick();
    assert.deepStrictEqual(calls, [{ batchId, checked: earlier }]);
    assert.deepStrictEqual(started, [plan()]);
  });

  it("an action's attempt is scanned, though no brewer runs it", async () => {
    const order = {
      kind: 'order',
      batchId: 'app-11',
      order: { issue: 11, repo: 'acme/app' },
    } as const;
    const route = { kind: 'route', batchId: 'app-11', recipe: 'ale', reason: 'label' } as const;
    assert.equal(log.issue(order, t0).kind, 'accepted');
    assert.equal(log.issue({ ...route, source: 'label' }, t0).kind, 'accepted');
    log.issue({ kind: 'cancel', batchId, ...by }, t0);
    parts = [{ at: minute(1), hit: true }];
    const { runner } = handRunner();
    const driver = await open(runner, { brews: () => false });
    await driver.tick();
    const found = lane(driver, 'app-11');
    assert.ok(found?.kind === 'stuck' && found.reason.kind === 'sanitize');
    assert.equal(found.reason.stepId, 'open');
  });

  it('a gate that cannot read the issue starts nothing and spends no attempt, and the next tick scans again', async () => {
    let failing = true;
    const unreadable: OrderSecretGate = async (batch, checked) => {
      if (failing) throw new Error('GitHub answered 502 to the events of acme/app#7');
      return gate(batch, checked);
    };
    const { runner, started } = handRunner();
    const driver = await open(runner, { orderSecrets: unreadable });
    await driver.tick();
    await driver.tick();
    assert.deepStrictEqual(started, []);
    assert.equal(lane(driver)?.kind, 'brewing');
    failing = false;
    await driver.tick();
    assert.deepStrictEqual(started, [plan()]);
  });

  it('a Brewery order is never scanned (regression test)', async () => {
    const order = { kind: 'order', batchId: '12-1', order: { issue: 12 } } as const;
    assert.equal(log.issue(order, t0).kind, 'accepted');
    const route = { kind: 'route', batchId: '12-1', recipe: 'pint', reason: 'label' } as const;
    assert.equal(log.issue({ ...route, source: 'label' }, t0).kind, 'accepted');
    log.issue({ kind: 'cancel', batchId, ...by }, t0);
    const { runner, started } = handRunner();
    await (await open(runner)).tick();
    assert.deepStrictEqual(started, [{ batchId: '12-1', stepId: 'plan', attempt: 1 }]);
    assert.deepStrictEqual(calls, []);
  });

  it("a check step's attempt starts without the scan, which reads nothing of the issue (regression test)", async () => {
    parts = [{ at: minute(1), hit: true }];
    const { runner, started } = handRunner();
    await (await open(runner, { brews: () => false })).tick();
    assert.deepStrictEqual(started, [plan()]);
    assert.deepStrictEqual(calls, []);
  });

  describe('the answers to the stop', () => {
    const stopped = async (more: Partial<DriverOptions> = {}) => {
      parts = [{ at: minute(1), hit: true }];
      const { runner, started, end } = handRunner();
      const driver = await open(runner, more);
      await driver.tick();
      assert.equal(stuckReason(driver).kind, 'sanitize');
      assert.deepStrictEqual(started, []);
      return { driver, started, end };
    };

    it('serve stopped between the stop and the answer: the next driver waits for the answer, scans nothing and starts nothing', async () => {
      const { driver } = await stopped();
      const seen = calls.length;
      driver.close();
      drivers.pop();
      const { runner, started } = handRunner();
      const next = await open(runner);
      await next.tick();
      await next.tick();
      assert.equal(stuckReason(next).kind, 'sanitize');
      assert.deepStrictEqual(started, []);
      assert.equal(calls.length, seen);
    });

    it('continue scans the issue again before the attempt, which starts once the secret is edited out', async () => {
      const { driver, started } = await stopped();
      // The engineer edited the token out; the part changed.
      parts = [{ at: minute(8), hit: false }];
      assert.equal(answer('continue'), 'accepted');
      await driver.tick();
      assert.deepStrictEqual(steps(started), ['plan']);
      assert.equal(calls.length, 2);
      assert.deepStrictEqual(
        events().filter(({ type }) => type === 'order.checked'),
        [checkedEvent(batchId, [checkedAt(issuePart, minute(8))])],
      );
    });

    it('continue with the secret still there stops the batch on the same question again', async () => {
      const { driver, started } = await stopped();
      assert.equal(answer('continue'), 'accepted');
      await driver.tick();
      assert.deepStrictEqual(started, []);
      assert.equal(calls.length, 2);
      assert.equal(stuckReason(driver).kind, 'sanitize');
    });

    it('continue after a part changed again between the stop and the answer scans the part as it is now', async () => {
      const { driver, started } = await stopped();
      // Edited, but not enough: the new text still holds a hit, a different one.
      parts = [{ at: minute(9), hit: true }];
      assert.equal(answer('continue'), 'accepted');
      await driver.tick();
      assert.deepStrictEqual(started, []);
      const reason = stuckReason(driver);
      assert.ok(reason.kind === 'sanitize');
      assert.equal(reason.found[0]?.at, minute(9));
    });

    it('continue after a comment with the secret was deleted starts the attempt', async () => {
      parts = [
        { at: minute(1), hit: false },
        { comment: 501, at: minute(4), hit: true },
      ];
      const { runner, started } = handRunner();
      const driver = await open(runner);
      await driver.tick();
      assert.equal(stuckReason(driver).kind, 'sanitize');
      parts = [{ at: minute(1), hit: false }];
      assert.equal(answer('continue'), 'accepted');
      await driver.tick();
      assert.deepStrictEqual(steps(started), ['plan']);
    });

    it('keep records the parts it showed as checked as they stood, edits nothing, and starts the attempt', async () => {
      const { driver, started } = await stopped();
      assert.equal(answer('keep'), 'accepted');
      assert.deepStrictEqual(
        events().filter(({ type }) => type === 'order.kept'),
        [{ type: 'order.kept', batchId, parts: [checkedAt(issuePart, minute(1))], ...by }],
      );
      await driver.tick();
      assert.deepStrictEqual(steps(started), ['plan']);
      assert.equal(lane(driver)?.kind, 'brewing');
    });

    it('keep leaves the hit alone for the next attempts too: it is checked at that change', async () => {
      const { driver, started, end } = await stopped();
      assert.equal(answer('keep'), 'accepted');
      await driver.tick();
      const [first] = started;
      assert.ok(first !== undefined);
      end(first);
      await driver.tick();
      await driver.tick();
      assert.deepStrictEqual(steps(started), ['plan', 'implement']);
    });

    it('keep does not cover a part that changed after it: the next scan finds it', async () => {
      const { driver, started } = await stopped();
      assert.equal(answer('keep'), 'accepted');
      parts = [{ at: minute(9), hit: true }];
      await driver.tick();
      assert.deepStrictEqual(started, []);
      assert.equal(stuckReason(driver).kind, 'sanitize');
    });

    it('stop ends the batch as a cancel does, and nothing starts', async () => {
      const { driver, started } = await stopped();
      assert.equal(answer('stop'), 'accepted');
      await driver.tick();
      assert.deepStrictEqual(started, []);
      assert.equal(lane(driver)?.kind, 'cancelled');
    });
  });

  describe('the attempts a person schedules again', () => {
    const blocked: Ending = { kind: 'blocked', blockerKind: 'environment', summary: 'no network' };

    it('a manual retry of a blocked step scans the issue again before its new attempt', async () => {
      const { runner, started, end } = handRunner();
      const driver = await open(runner);
      await driver.tick();
      end(plan(), blocked);
      await driver.tick();
      assert.equal(stuckReason(driver).kind, 'blocked');
      // The issue was edited while the batch waited, and the edit holds a token.
      parts = [{ at: minute(8), hit: true }];
      assert.equal(log.issue({ kind: 'retry', batchId, ...by }, t0).kind, 'accepted');
      await driver.tick();
      assert.deepStrictEqual(started, [plan(1)]);
      assert.equal(calls.length, 2);
      const reason = stuckReason(driver);
      assert.ok(reason.kind === 'sanitize' && reason.stepId === 'plan', reason.kind);
    });

    it('a rewind to a step scans the issue again before its new attempt', async () => {
      const { runner, started, end } = handRunner();
      const driver = await open(runner);
      await driver.tick();
      end(plan());
      await driver.tick();
      await driver.tick();
      end({ batchId, stepId: 'implement', attempt: 1 }, blocked);
      await driver.tick();
      assert.equal(stuckReason(driver).kind, 'blocked');
      parts = [{ at: minute(8), hit: true }];
      const shas = { 'acme/app': 'a'.repeat(40) };
      const rewind = { kind: 'rewind', batchId, toStepId: 'plan', shas, ...by } as const;
      assert.equal(log.issue(rewind, t0).kind, 'accepted');
      await driver.tick();
      assert.deepStrictEqual(started, [plan(1), { batchId, stepId: 'implement', attempt: 1 }]);
      assert.equal(calls.length, 3);
      const reason = stuckReason(driver);
      assert.ok(reason.kind === 'sanitize' && reason.stepId === 'plan', reason.kind);
    });
  });

  describe("a batch held before its first step, the Innkeeper's", () => {
    const mashed = 'app-11';

    beforeEach(() => {
      log.issue({ kind: 'cancel', batchId, ...by }, t0);
      const order = {
        kind: 'order',
        batchId: mashed,
        order: { issue: 11, repo: 'acme/app' },
      } as const;
      assert.equal(log.issue(order, t0).kind, 'accepted');
      const route = { kind: 'route', batchId: mashed, recipe: 'mash-in', reason: 'label' } as const;
      assert.equal(log.issue({ ...route, source: 'label' }, t0).kind, 'accepted');
      parts = [{ at: minute(1), hit: true }];
    });

    const held = async () => {
      const { runner, started } = handRunner();
      const driver = await open(runner);
      await driver.tick();
      const found = lane(driver, mashed);
      assert.ok(found?.kind === 'stuck' && found.reason.kind === 'sanitize', `${found?.kind}`);
      assert.equal(found.reason.stepId, 'ask');
      assert.deepStrictEqual(started, []);
      return { driver, started };
    };
    const answerMashed = (word: string) =>
      log.issue(
        {
          kind: 'answer',
          batchId: mashed,
          ...by,
          answers: [{ q: ORDER_SECRET_QUESTION, answer: word }],
        },
        t0,
      ).kind;

    it('is held before its Innkeeper reads the issue, and starts it once the engineer continues', async () => {
      const { driver, started } = await held();
      parts = [{ at: minute(8), hit: false }];
      assert.equal(answerMashed('continue'), 'accepted');
      await driver.tick();
      assert.deepStrictEqual(steps(started), ['ask']);
      assert.equal(lane(driver, mashed)?.kind, 'brewing');
    });

    it('is held again by a continue that leaves the secret in, and its stop ends the batch', async () => {
      const { driver, started } = await held();
      assert.equal(answerMashed('continue'), 'accepted');
      await driver.tick();
      assert.deepStrictEqual(started, []);
      assert.equal(answerMashed('stop'), 'accepted');
      assert.equal(lane(driver, mashed)?.kind, 'cancelled');
    });
  });

  it('gives a second order of the same issue what an earlier order of it passed, and nothing of another issue', async () => {
    const earlier = eventBuilders['batch.ordered']({
      batchId: 'app-6',
      order: { issue: 7, repo: 'acme/app' },
    });
    const other = eventBuilders['batch.ordered']({
      batchId: 'app-9',
      order: { issue: 9, repo: 'acme/app' },
    });
    store.withTransaction((tx) => {
      tx.append(earlier);
      tx.append(checkedEvent('app-6', [checkedAt(issuePart, minute(1))]));
      tx.append(other);
      tx.append(checkedEvent('app-9', [checkedAt(commentPart(3), minute(2))]));
    });
    const { runner } = handRunner();
    await (await open(runner)).tick();
    assert.deepStrictEqual(
      calls.filter((call) => call.batchId === batchId),
      [{ batchId, checked: [checkedAt(issuePart, minute(1))] }],
    );
  });
});
