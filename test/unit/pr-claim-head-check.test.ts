// A batch that claimed a pull request (`foedrum pr`) is held to the head a person approved: the
// driver reads the pull request's head before each attempt starts, and a head that moved stops the
// batch for a person, with no attempt started. A fake read and a runner the test ends by hand;
// no GitHub.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { AttemptRef } from '../../src/engine/attempt-key.ts';
import { attemptKey } from '../../src/engine/attempt-key.ts';
import type { AttemptEnd, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import { type Driver, type DriverOptions, openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import type { Batch } from '../../src/engine/fold.ts';
import { createPullRequestHeadCheck } from '../../src/engine/pull-request-claims.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import {
  APPROVED_HEAD,
  claimOrigin,
  MOVED_HEAD,
  pullRequestFacts,
} from '../helpers/pull-request-claim.ts';

const t0 = new Date('2026-11-10T12:00:00.000Z');
const recipes = fakeRecipes({ pint: fakeRecipe({ steps: ['plan', 'implement'] }) });
const batchId = 'web-7';
const HEAD = APPROVED_HEAD;
const MOVED = MOVED_HEAD;
const by = { by: 'ada', via: 'terminal' } as const;
const facts = (head: string) => pullRequestFacts(head);

/** A runner whose attempts run until the test ends them. */
const handRunner = () => {
  const started: AttemptRef[] = [];
  const running = new Set<string>();
  const runner: BrewerRunner = {
    start: ({ ref }) => {
      started.push(ref);
      running.add(attemptKey.encode(ref));
      const ended = new Promise<AttemptEnd>(() => {});
      return { ended, stop: () => {} };
    },
    progress: (ref) =>
      running.has(attemptKey.encode(ref))
        ? { lastProgressAt: t0, turnsWithoutProgress: 0 }
        : undefined,
  };
  return { runner, started };
};

/** A runner whose attempts of the step `endsAt` end at once, done, and whose others run on. */
const endingRunner = (endsAt: string) => {
  const started: AttemptRef[] = [];
  const runner: BrewerRunner = {
    start: ({ ref }) => {
      started.push(ref);
      const ended = new Promise<AttemptEnd>((resolve) => {
        if (ref.stepId === endsAt) {
          resolve({
            ending: {
              kind: 'succeeded',
              output: { status: 'done', summary: 'Planned', assumptions: [] },
            },
          });
        }
      });
      return { ended, stop: () => {} };
    },
    progress: () => undefined,
  };
  return { runner, started };
};

describe('a batch held to the head of the pull request it claimed', () => {
  let store: EventStore;
  let log: CommandLog;
  const drivers: Driver[] = [];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
    // `foedrum pr` ordered acme/web#7 at HEAD, and its recipe was chosen: plan#1 is scheduled.
    const order = {
      kind: 'order_again',
      batchId,
      order: { issue: 7, repo: 'acme/web' },
      ...by,
      claimedPullRequest: claimOrigin(HEAD),
    } as const;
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

  const open = async (runner: BrewerRunner, more: Partial<DriverOptions>): Promise<Driver> => {
    const driver = await openDriver({
      store,
      runner,
      recipes,
      clock: () => t0,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      ...more,
    });
    drivers.push(driver);
    return driver;
  };
  const lane = (driver: Driver) => driver.state().batches.get(batchId)?.lane;
  const attemptsOf = (driver: Driver) => [
    ...(driver.state().batches.get(batchId)?.steps.get('plan')?.attempts.values() ?? []),
  ];

  describe('the check', () => {
    const batchOf = () => {
      const batch = log.state().batches.get(batchId);
      assert.ok(batch !== undefined);
      return batch;
    };

    it('says what moved when the head is not the one that was approved', async () => {
      const asked: string[] = [];
      const check = createPullRequestHeadCheck({
        reads: {
          read: async (repo, number) => {
            asked.push(`${repo}#${number}`);
            return facts(MOVED);
          },
        },
      });
      assert.deepStrictEqual(await check(batchOf()), { approved: HEAD, now: MOVED });
      assert.deepStrictEqual(asked, ['acme/web#7']);
    });

    it('says nothing when the head is the one that was approved', async () => {
      const check = createPullRequestHeadCheck({ reads: { read: async () => facts(HEAD) } });
      assert.equal(await check(batchOf()), undefined);
    });

    it('reads nothing for a batch that claimed no pull request', async () => {
      assert.equal(
        log.issue({ kind: 'order', batchId: '12-1', order: { issue: 12 } }, t0).kind,
        'accepted',
      );
      assert.equal(
        log.issue({ kind: 'order', batchId: 'web-9', order: { issue: 9, repo: 'acme/web' } }, t0)
          .kind,
        'accepted',
      );
      const asked: string[] = [];
      const check = createPullRequestHeadCheck({
        reads: {
          read: async (repo, number) => {
            asked.push(`${repo}#${number}`);
            return facts(MOVED);
          },
        },
      });
      for (const id of ['12-1', 'web-9']) {
        const batch = log.state().batches.get(id);
        assert.ok(batch !== undefined);
        assert.equal(await check(batch), undefined, id);
      }
      assert.deepStrictEqual(asked, []);
    });

    it('rejects when the pull request cannot be read, so no one takes it for an unmoved head', async () => {
      const check = createPullRequestHeadCheck({
        reads: {
          read: async () => {
            throw new Error('GitHub answered 502 to the pull request acme/web#7');
          },
        },
      });
      await assert.rejects(check(batchOf()), /GitHub answered 502/);
    });

    it('passes its signal to the read', async () => {
      const controller = new AbortController();
      let given: AbortSignal | undefined;
      const check = createPullRequestHeadCheck({
        reads: {
          read: async (_repo, _number, signal) => {
            given = signal;
            return facts(HEAD);
          },
        },
      });
      await check(batchOf(), controller.signal);
      assert.equal(given, controller.signal);
    });
  });

  describe('the driver', () => {
    it('starts no attempt and stops the batch for a person when the head moved', async () => {
      const { runner, started } = handRunner();
      const driver = await open(runner, {
        headCheck: async () => ({ approved: HEAD, now: MOVED }),
      });
      await driver.tick();
      assert.deepStrictEqual(started, []);
      assert.equal(lane(driver)?.kind, 'stuck');
      assert.deepStrictEqual(
        attemptsOf(driver).map(({ attempt, phase }) => [attempt, phase]),
        [[1, 'scheduled']],
      );
    });

    it('stays stopped on the next tick, still starting nothing', async () => {
      const { runner, started } = handRunner();
      const driver = await open(runner, {
        headCheck: async () => ({ approved: HEAD, now: MOVED }),
      });
      await driver.tick();
      await driver.tick();
      assert.deepStrictEqual(started, []);
      assert.equal(lane(driver)?.kind, 'stuck');
    });

    it('lets a person cancel the batch it stopped, which ends it', async () => {
      const { runner } = handRunner();
      const driver = await open(runner, {
        headCheck: async () => ({ approved: HEAD, now: MOVED }),
      });
      await driver.tick();
      assert.equal(lane(driver)?.kind, 'stuck');
      assert.equal(log.issue({ kind: 'cancel', batchId, ...by }, t0).kind, 'accepted');
      assert.equal(log.state().batches.get(batchId)?.lane.kind, 'cancelled');
    });

    it('starts the attempt when the head is the one that was approved', async () => {
      const { runner, started } = handRunner();
      const driver = await open(runner, { headCheck: async () => undefined });
      await driver.tick();
      assert.deepStrictEqual(started, [{ batchId, stepId: 'plan', attempt: 1 }]);
      assert.equal(lane(driver)?.kind, 'brewing');
    });

    it('starts nothing and spends no attempt when the head cannot be read, and reads it again at the next tick', async () => {
      const { runner, started } = handRunner();
      let failing = true;
      const driver = await open(runner, {
        headCheck: async () => {
          if (failing) throw new Error('GitHub answered 502 to the pull request acme/web#7');
          return undefined;
        },
      });
      await driver.tick();
      await driver.tick();
      assert.deepStrictEqual(started, []);
      assert.deepStrictEqual(
        attemptsOf(driver).map(({ attempt, phase }) => [attempt, phase]),
        [[1, 'scheduled']],
      );
      failing = false;
      await driver.tick();
      assert.deepStrictEqual(started, [{ batchId, stepId: 'plan', attempt: 1 }]);
    });

    it('holds a batch whose pull request head moved, reading the pull request as it stands now', async () => {
      const { runner, started } = handRunner();
      const headCheck = createPullRequestHeadCheck({ reads: { read: async () => facts(MOVED) } });
      const driver = await open(runner, { headCheck });
      await driver.tick();
      assert.deepStrictEqual(started, []);
      assert.equal(lane(driver)?.kind, 'stuck');
    });

    describe('between two steps', () => {
      /** The head moves once plan#1 has finished: the check before implement#1 sees it moved. */
      const movesAfterPlan = (batch: Batch) =>
        batch.steps.get('plan')?.attempts.get(1)?.phase === 'finished'
          ? { approved: HEAD, now: MOVED }
          : undefined;
      const phasesOf = (driver: Driver, stepId: string) =>
        [...(driver.state().batches.get(batchId)?.steps.get(stepId)?.attempts.values() ?? [])].map(
          ({ attempt, phase }) => [attempt, phase],
        );
      /** Ticks until `done` holds, at most five times: the ends are recorded within a tick or two. */
      const tickUntil = async (driver: Driver, done: () => boolean) => {
        for (let ticks = 0; ticks < 5 && !done(); ticks++) await driver.tick();
      };

      it('checks the head before the attempt that follows a finished one, not only before the first', async () => {
        const { runner, started } = endingRunner('plan');
        const driver = await open(runner, { headCheck: async (batch) => movesAfterPlan(batch) });
        await tickUntil(driver, () => lane(driver)?.kind === 'stuck');
        // plan#1 ran and finished, so the first check passed; the check before implement#1 stopped it.
        assert.deepStrictEqual(phasesOf(driver, 'plan'), [[1, 'finished']]);
        assert.deepStrictEqual(started, [{ batchId, stepId: 'plan', attempt: 1 }]);
        assert.equal(lane(driver)?.kind, 'stuck');
        assert.deepStrictEqual(phasesOf(driver, 'implement'), [[1, 'scheduled']]);
      });

      it('goes on to the next attempt when the head did not move between the steps', async () => {
        const { runner, started } = endingRunner('plan');
        const driver = await open(runner, { headCheck: async () => undefined });
        await tickUntil(driver, () => started.length === 2);
        assert.deepStrictEqual(started, [
          { batchId, stepId: 'plan', attempt: 1 },
          { batchId, stepId: 'implement', attempt: 1 },
        ]);
      });
    });

    it('starts the attempt of a batch whose pull request head is as approved, reading it as it stands now', async () => {
      const { runner, started } = handRunner();
      const headCheck = createPullRequestHeadCheck({ reads: { read: async () => facts(HEAD) } });
      const driver = await open(runner, { headCheck });
      await driver.tick();
      assert.deepStrictEqual(started, [{ batchId, stepId: 'plan', attempt: 1 }]);
    });
  });
});
