// The system run of the guest-tasting recipe and the driver: a check step after `checks` that only a
// proven Dependabot bump gets, the reverse of the Taster's skip. The same proof (`bumpCheck`)
// decides both, a read that fails starts nothing and spends no attempt, and a claimed pull request
// that is no proven bump records why its run was skipped. Fakes for the runner and the proof: no
// process.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { AttemptEnd, AttemptStart, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import { type Driver, type DriverOptions, openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { PULL_REQUEST_RECIPE } from '../../src/engine/pull-request-claims.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { APPROVED_HEAD, claimOrigin } from '../helpers/pull-request-claim.ts';

const t0 = new Date('2026-12-19T12:00:00.000Z');
const batchId = 'web-7';
const by = { by: 'ada', via: 'terminal' } as const;

// The guest recipe's line: the checks, the system run, then the Taster.
const recipes = fakeRecipes({
  [PULL_REQUEST_RECIPE]: fakeRecipe({
    steps: ['checks', 'run', 'taste'],
    checks: ['checks', 'run'],
    guest: true,
  }),
});

describe('the driver and the system run of a claimed pull request', () => {
  let store: EventStore;
  let log: CommandLog;
  const drivers: Driver[] = [];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
    const order = {
      kind: 'order_again',
      batchId,
      order: { issue: 7, repo: 'acme/web' },
      ...by,
      claimedPullRequest: claimOrigin(APPROVED_HEAD),
    } as const;
    assert.equal(log.issue(order, t0).kind, 'accepted');
    const route = {
      kind: 'route',
      batchId,
      recipe: PULL_REQUEST_RECIPE,
      reason: 'label',
      source: 'label',
    } as const;
    assert.equal(log.issue(route, t0).kind, 'accepted');
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
  });

  /** A runner whose attempts all end at once, done, and that records the attempts it started. */
  const instantRunner = () => {
    const started: string[] = [];
    const runner: BrewerRunner = {
      start: ({ ref }: AttemptStart) => {
        started.push(ref.stepId);
        const ended = Promise.resolve<AttemptEnd>({
          ending: {
            kind: 'succeeded',
            output: { status: 'done', summary: 'Done', assumptions: [] },
          },
        });
        return { ended, stop: () => {} };
      },
      progress: () => undefined,
    };
    return { runner, started };
  };

  const open = async (runner: BrewerRunner, more: Partial<DriverOptions>) => {
    const driver = await openDriver({
      store,
      runner,
      recipes,
      clock: () => t0,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      // Only the Taster's step is a brewer's; the check step and the system run start no claude.
      brews: ({ stepId }) => stepId === 'taste',
      runsSystem: ({ stepId }) => stepId === 'run',
      ...more,
    });
    drivers.push(driver);
    return driver;
  };
  const attempts = (driver: Driver, stepId: string) => [
    ...(driver.state().batches.get(batchId)?.steps.get(stepId)?.attempts.values() ?? []),
  ];
  const tickUntil = async (driver: Driver, done: () => boolean) => {
    for (let ticks = 0; ticks < 8 && !done(); ticks++) await driver.tick();
  };
  const skippedEvents = () =>
    store
      .eventsAfter(0)
      .flatMap(({ event }) => (event.type === 'step.skipped' ? [event] : []))
      .map(({ stepId, when }) => ({ stepId, when }));

  it('a claimed pull request that is not a proven bump skips the system run and says why', async () => {
    const { runner, started } = instantRunner();
    const driver = await open(runner, { bumpCheck: async () => false });
    await tickUntil(driver, () => started.includes('taste'));
    assert.deepEqual(started, ['checks', 'taste']);
    assert.equal(driver.state().batches.get(batchId)?.skipped?.has('run'), true);
    assert.deepEqual(
      attempts(driver, 'run').map(({ attempt, phase }) => [attempt, phase]),
      [[1, 'finished']],
    );
    const [skipped, ...rest] = skippedEvents();
    assert.deepEqual(rest, []);
    assert.equal(skipped?.stepId, 'run');
    // The Taster's own skip says `dependabot`: the run's says the opposite, that no bump was proven.
    assert.equal(skipped?.when, 'not a Dependabot bump');
  });

  it('starts no system run and spends no attempt while GitHub cannot be read, and reads again at the next tick', async () => {
    const { runner, started } = instantRunner();
    let failing = true;
    const driver = await open(runner, {
      bumpCheck: async () => {
        if (failing) throw new Error('GitHub answered 502 to the pull request acme/web#7');
        return false;
      },
    });
    await tickUntil(driver, () => started.includes('checks'));
    await driver.tick();
    await driver.tick();
    assert.deepEqual(started, ['checks']);
    assert.deepEqual(
      attempts(driver, 'run').map(({ attempt, phase }) => [attempt, phase]),
      [[1, 'scheduled']],
    );
    failing = false;
    await tickUntil(driver, () => started.includes('taste'));
    assert.deepEqual(started, ['checks', 'taste']);
    assert.equal(driver.state().batches.get(batchId)?.skipped?.has('run'), true);
  });

  it('does not skip the system run of a proven bump, only its Taster (regression test)', async () => {
    const { runner, started } = instantRunner();
    const driver = await open(runner, { bumpCheck: async () => true });
    await tickUntil(driver, () =>
      attempts(driver, 'taste').some(({ phase }) => phase === 'finished'),
    );
    assert.deepEqual(started, ['checks', 'run']);
    assert.equal(driver.state().batches.get(batchId)?.skipped?.has('taste'), true);
    assert.equal(driver.state().batches.get(batchId)?.skipped?.has('run'), false);
  });
});
