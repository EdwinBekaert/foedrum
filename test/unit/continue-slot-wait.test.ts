// The orders a continue makes wait for a slot of the open-order limit: what the fold
// keeps of them, what the driver does when their slot comes, and what `foedrum continue` says.

import assert from 'node:assert/strict';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CliContext, type CliResult, runCli } from '../../src/cli/run.ts';
import type { AttemptEnd, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Command } from '../../src/engine/decide.ts';
import { type Driver, openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openOrders, waitingOrders } from '../../src/engine/limits.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { planTick } from '../../src/engine/supervisor.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import { breweryConfig } from '../helpers/brewery-config.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { linux } from '../helpers/doctor-facts.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { continueCommand, pauseCommand } from '../helpers/pause-commands.ts';
import { windDownCommand } from '../helpers/wind-down.ts';

const cwd = join(sep, 'work', 'brewery');
const t0 = new Date('2026-10-15T12:00:00.000Z');
const at = (minutes: number): Date => new Date(t0.getTime() + minutes * 60_000);
const recipes = fakeRecipes({
  half: fakeRecipe({ steps: ['plan'] }),
  pair: fakeRecipe({ steps: ['plan', 'implement'] }),
});

describe('the orders a continue makes wait for a slot (ADR 0464)', () => {
  let store: EventStore;
  let log: CommandLog;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
  });
  afterEach(() => store.close());

  const accept = (command: Command): void => {
    const decision = log.issue(command, t0);
    assert.equal(decision.kind, 'accepted', JSON.stringify([command, decision]));
  };
  /** Orders the Brewery issue `number` and routes it to `recipe`: its plan is scheduled. */
  const brewing = (number: number, recipe = 'half'): void => {
    accept({ kind: 'order', batchId: `${number}-1`, order: { issue: number } });
    accept({
      kind: 'route',
      batchId: `${number}-1`,
      recipe,
      reason: `the label recipe:${recipe}`,
      source: 'label',
    });
  };
  const start = (batchId: string): void =>
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({ at: t0.toISOString(), batchId, stepId: 'plan' }),
    });
  const waiting = (): readonly string[] | undefined => log.state().pauses.continued;
  /** Orders the issue `number`, runs its plan and ends it blocked: its batch is Stuck. */
  const stuck = (number: number): void => {
    brewing(number);
    start(`${number}-1`);
    accept({
      kind: 'finish',
      batchId: `${number}-1`,
      stepId: 'plan',
      attempt: 1,
      ending: { kind: 'blocked', blockerKind: 'environment', summary: 'CI is down' },
    });
    assert.equal(log.state().batches.get(`${number}-1`)?.lane.kind, 'stuck');
  };

  describe('the fold', () => {
    it('keeps the orders in the order they continued, and none of an order with an attempt running', () => {
      brewing(1);
      brewing(2);
      brewing(3, 'pair');
      start('3-1');
      for (const number of [2, 1, 3]) accept(pauseCommand(number));
      for (const number of [2, 1, 3]) accept(continueCommand(number));
      assert.deepStrictEqual(waiting(), ['#2', '#1']);
    });

    it('keeps an order whose batch is still Ordered when it continues, and it waits at the limit', () => {
      brewing(1);
      accept({ kind: 'order', batchId: '2-1', order: { issue: 2 } });
      assert.equal(log.state().batches.get('2-1')?.lane.kind, 'ordered');
      accept(pauseCommand(2));
      accept(continueCommand(2));
      assert.deepStrictEqual(waiting(), ['#2']);
      assert.deepStrictEqual([...waitingOrders(log.state(), 1).keys()], ['#2']);
      assert.deepStrictEqual([...openOrders(log.state(), 1).keys()], ['#1']);
    });

    it('keeps an order whose batch is Conditioning among the continued, with no slot and no wait for one', () => {
      brewing(2);
      accept({ kind: 'order', batchId: '1-1', order: { issue: 1 } });
      accept({ kind: 'order', batchId: '9-1', order: { issue: 9 } });
      accept({ kind: 'wait', batchId: '1-1', on: { kind: 'sibling', batchId: '9-1' } });
      accept({ kind: 'cancel', batchId: '9-1', by: 'ada', via: 'terminal' });
      assert.equal(log.state().batches.get('1-1')?.lane.kind, 'conditioning');
      accept(pauseCommand(1));
      accept(continueCommand(1));
      assert.deepStrictEqual(waiting(), ['#1']);
      assert.deepStrictEqual([...waitingOrders(log.state(), 1).keys()], []);
      assert.deepStrictEqual([...openOrders(log.state(), 2).keys()], ['#2']);
    });

    it('ends the wait of an order that is paused again, and of every order under --all', () => {
      for (const number of [1, 2, 3]) brewing(number);
      for (const number of [1, 2, 3]) accept(pauseCommand(number));
      for (const number of [1, 2, 3]) accept(continueCommand(number));
      assert.deepStrictEqual(waiting(), ['#1', '#2', '#3']);
      accept(pauseCommand(2));
      assert.deepStrictEqual(waiting(), ['#1', '#3']);
      accept(pauseCommand());
      assert.equal(waiting(), undefined);
    });

    it('ends the wait of an order whose attempt starts, and of no other', () => {
      brewing(1);
      brewing(2);
      for (const number of [1, 2]) accept(pauseCommand(number));
      for (const number of [1, 2]) accept(continueCommand(number));
      start('2-1');
      assert.deepStrictEqual(waiting(), ['#1']);
    });

    it('ends the wait of an order when a new batch of it is ordered, and of no other', () => {
      brewing(1);
      brewing(2);
      accept(pauseCommand(1));
      accept(pauseCommand(2));
      accept(continueCommand(1));
      accept(continueCommand(2));
      assert.deepStrictEqual(waiting(), ['#1', '#2']);
      accept({ kind: 'cancel', batchId: '1-1', by: 'ada', via: 'terminal' });
      accept({ kind: 'order', batchId: '1-2', order: { issue: 1 } });
      assert.deepStrictEqual(waiting(), ['#2']);
    });

    it('lists each order once: no order continues under --all, so continue --all adds none twice', () => {
      brewing(1);
      brewing(2);
      accept(pauseCommand(1));
      accept(pauseCommand());
      const decision = log.issue(continueCommand(1), t0);
      assert.equal(decision.kind, 'refused');
      assert.match(
        decision.kind === 'refused' ? decision.reason : '',
        /^the whole Brewery is paused: foedrum continue --all lifts it/,
      );
      accept(continueCommand());
      assert.deepStrictEqual(waiting(), ['#1', '#2']);
    });
  });

  describe('a Stuck order (#1758, amends ADR 0464)', () => {
    it('takes no slot and waits for none while it only waits for a person, though it stays among the continued', () => {
      stuck(2);
      accept(pauseCommand(2));
      brewing(1);
      accept(continueCommand(2));
      assert.deepStrictEqual(waiting(), ['#2']);
      assert.deepStrictEqual([...waitingOrders(log.state(), 1).keys()], []);
      assert.deepStrictEqual([...openOrders(log.state(), 2).keys()], ['#1']);
    });

    it('keeps waiting when a retry gives its step another attempt', () => {
      stuck(2);
      accept(pauseCommand(2));
      brewing(1);
      accept(continueCommand(2));
      accept({ kind: 'retry', batchId: '2-1', by: 'ada', via: 'terminal' });
      assert.equal(log.state().batches.get('2-1')?.lane.kind, 'brewing');
      assert.deepStrictEqual([...waitingOrders(log.state(), 1).keys()], ['#2']);
      assert.deepStrictEqual([...openOrders(log.state(), 1).keys()], ['#1']);
    });

    it('a continued order that waits for a person holds up no continued order behind it', () => {
      stuck(1);
      brewing(2);
      stuck(3);
      accept(pauseCommand());
      accept(continueCommand());
      assert.deepStrictEqual(waiting(), ['#1', '#2', '#3']);
      assert.deepStrictEqual([...openOrders(log.state(), 1).keys()], ['#2']);
      assert.deepStrictEqual([...waitingOrders(log.state(), 1).keys()], []);
      // Retried, each takes its place again in the order it continued.
      for (const number of [3, 1]) {
        accept({ kind: 'retry', batchId: `${number}-1`, by: 'ada', via: 'terminal' });
      }
      assert.deepStrictEqual([...openOrders(log.state(), 1).keys()], ['#1']);
      assert.deepStrictEqual([...waitingOrders(log.state(), 1).keys()], ['#2', '#3']);
    });

    it('takes a slot at once when the others leave one: regression test', () => {
      stuck(2);
      accept(pauseCommand(2));
      brewing(1);
      accept(continueCommand(2));
      accept({ kind: 'retry', batchId: '2-1', by: 'ada', via: 'terminal' });
      assert.deepStrictEqual([...openOrders(log.state(), 2).keys()].sort(), ['#1', '#2']);
      assert.deepStrictEqual([...waitingOrders(log.state(), 2).keys()], []);
    });
  });

  describe('the supervisor', () => {
    const noProgress = { progress: () => undefined };
    /** The commands a tick at minute 61 plans for the order of batch 2-1, under `openOrders`. */
    const planned = (openOrders: number) =>
      planTick({
        state: log.state(),
        due: [{ batchId: '2-1', deadlineAt: at(60) }],
        expiredLeases: [],
        progress: noProgress,
        recipes,
        now: at(61),
        openOrders,
      }).commands;

    it('expires the scheduled attempt of a continued order that has its slot, and of none that waits for one', () => {
      brewing(1);
      brewing(2);
      accept(pauseCommand(2));
      accept(continueCommand(2));
      assert.deepStrictEqual(planned(1), []);
      assert.deepStrictEqual(planned(2), [
        { kind: 'expire', batchId: '2-1', stepId: 'plan', attempt: 1 },
      ]);
    });
  });

  describe('the driver', () => {
    const drivers: Driver[] = [];
    afterEach(() => {
      for (const driver of drivers.splice(0)) driver.close();
    });
    /** A runner whose attempts never end by themselves. */
    const hung: BrewerRunner = {
      start: () => ({ ended: new Promise<AttemptEnd>(() => {}), stop: () => {} }),
      progress: () => undefined,
    };
    const deadlineOf = (driver: Driver, batchId: string): string | undefined =>
      driver.state().batches.get(batchId)?.steps.get('plan')?.attempts.get(1)?.deadlineAt;

    it('starts no attempt of a continued Stuck order that retries while it waits, and starts it once a slot frees', async () => {
      // Order 2 is Stuck and paused; order 1 takes the slot; order 2 continues and retries.
      stuck(2);
      accept(pauseCommand(2));
      brewing(1);
      accept(continueCommand(2));
      accept({ kind: 'retry', batchId: '2-1', by: 'ada', via: 'terminal' });
      const started: string[] = [];
      const runner: BrewerRunner = {
        start: ({ ref }) => {
          started.push(`${ref.batchId} ${ref.stepId}#${ref.attempt}`);
          return { ended: new Promise<AttemptEnd>(() => {}), stop: () => {} };
        },
        progress: () => undefined,
      };
      const driver = await openDriver({
        store,
        runner,
        recipes,
        clock: () => t0,
        lock: () => fakeLock('cellar'),
        takes: () => true,
        stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
        limits: () => defaultLimits,
        openOrders: 1,
      });
      drivers.push(driver);
      await driver.tick();
      await driver.tick();
      assert.deepStrictEqual(started, ['1-1 plan#1']);
      accept({ kind: 'cancel', batchId: '1-1', by: 'ada', via: 'terminal' });
      await driver.tick();
      await driver.tick();
      assert.deepStrictEqual(started, ['1-1 plan#1', '2-1 plan#2']);
    });

    it('gives the attempt of an order a new deadline from the moment its slot comes', async () => {
      let now = t0;
      for (const number of [1, 2, 3]) brewing(number);
      accept(pauseCommand(3));
      const driver = await openDriver({
        store,
        runner: hung,
        recipes,
        clock: () => now,
        lock: () => fakeLock('cellar'),
        takes: () => true,
        stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
        limits: () => defaultLimits,
        openOrders: 2,
      });
      drivers.push(driver);
      await driver.tick();
      accept(continueCommand(3));
      assert.equal(deadlineOf(driver, '3-1'), at(60).toISOString());
      now = at(10);
      await driver.tick();
      assert.equal(
        driver.state().batches.get('3-1')?.steps.get('plan')?.attempts.get(1)?.phase,
        'scheduled',
      );
      accept({ kind: 'cancel', batchId: '1-1', by: 'ada', via: 'terminal' });
      await driver.tick();
      await driver.tick();
      assert.equal(
        driver.state().batches.get('3-1')?.steps.get('plan')?.attempts.get(1)?.phase,
        'started',
      );
      assert.equal(deadlineOf(driver, '3-1'), at(70).toISOString());
    });

    it("leaves the attempt's deadline where it is from tick to tick while its order still waits", async () => {
      let now = t0;
      for (const number of [1, 2, 3]) brewing(number);
      accept(pauseCommand(3));
      const driver = await openDriver({
        store,
        runner: hung,
        recipes,
        clock: () => now,
        lock: () => fakeLock('cellar'),
        takes: () => true,
        stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
        limits: () => defaultLimits,
        openOrders: 2,
      });
      drivers.push(driver);
      await driver.tick();
      accept(continueCommand(3));
      for (const minute of [10, 20]) {
        now = at(minute);
        await driver.tick();
      }
      assert.deepStrictEqual([...waitingOrders(driver.state(), 2).keys()], ['#3']);
      assert.equal(deadlineOf(driver, '3-1'), at(60).toISOString());
    });

    it('does not make the order Stuck for the deadline that ran out while it waited, once its slot comes', async () => {
      let now = t0;
      for (const number of [1, 2, 3]) brewing(number);
      accept(pauseCommand(3));
      const driver = await openDriver({
        store,
        runner: hung,
        recipes,
        clock: () => now,
        lock: () => fakeLock('cellar'),
        takes: () => true,
        stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
        limits: () => defaultLimits,
        openOrders: 2,
      });
      drivers.push(driver);
      await driver.tick();
      accept(continueCommand(3));
      // Its deadline from the continue is at minute 60: the wait outlasts it.
      now = at(90);
      await driver.tick();
      assert.equal(driver.state().batches.get('3-1')?.lane.kind, 'brewing');
      accept({ kind: 'cancel', batchId: '1-1', by: 'ada', via: 'terminal' });
      await driver.tick();
      await driver.tick();
      assert.equal(driver.state().batches.get('3-1')?.lane.kind, 'brewing');
      assert.equal(
        driver.state().batches.get('3-1')?.steps.get('plan')?.attempts.get(1)?.phase,
        'started',
      );
      assert.equal(deadlineOf(driver, '3-1'), at(150).toISOString());
    });

    it('gives the attempt a new deadline when the slot comes in the middle of a drive, after the old one ran out', async () => {
      let now = t0;
      const ends: Array<(end: AttemptEnd) => void> = [];
      const runner: BrewerRunner = {
        start: () => ({
          ended: new Promise<AttemptEnd>((resolve) => ends.push(resolve)),
          stop: () => {},
        }),
        progress: () => undefined,
      };
      brewing(1);
      brewing(2);
      accept(pauseCommand(2));
      const driver = await openDriver({
        store,
        runner,
        recipes,
        clock: () => now,
        lock: () => fakeLock('cellar'),
        takes: () => true,
        stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
        limits: () => defaultLimits,
        openOrders: 1,
      });
      drivers.push(driver);
      await driver.tick();
      assert.equal(ends.length, 1);
      accept(continueCommand(2));
      // A drive, not a tick: the supervisor would expire the running attempt of order 1 as well.
      now = at(90);
      await driver.drive();
      assert.equal(ends.length, 1);
      assert.equal(deadlineOf(driver, '2-1'), at(60).toISOString());
      ends[0]?.({
        ending: {
          kind: 'succeeded',
          output: { status: 'done', summary: 'Done', assumptions: [] },
        },
      });
      await driver.drive();
      assert.equal(ends.length, 2);
      assert.equal(
        driver.state().batches.get('2-1')?.steps.get('plan')?.attempts.get(1)?.phase,
        'started',
      );
      assert.equal(deadlineOf(driver, '2-1'), at(150).toISOString());
    });
  });
});

describe('foedrum continue at the open-order limit (ADR 0464)', () => {
  let store: EventStore;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
  });
  afterEach(() => store.close());

  const config = (openOrders: number) => () =>
    BreweryConfig.parse(
      breweryConfig({ brewery: 'acme/brewery', users: ['ada'], repositories: {}, openOrders }),
    );
  const run = (argv: string[], openOrders: number): Promise<CliResult> =>
    runCli(argv, {
      cwd,
      gatherDoctorFacts: async () => linux(),
      // A serve drives this Brewery, so no line above the batches says that none does.
      openStore: () => ({ ...store, serveSeen: () => t0, close: () => {} }),
      openWritableStore: () => ({ ...store, close: () => {} }),
      recipes: () => recipes,
      brewers: () => assert.fail('no brewer files to read'),
      lenses: () => assert.fail('no lens files to read'),
      user: () => 'ada',
      surface: 'terminal',
      now: () => t0,
      zone: () => 'UTC',
      readKeptBranches: async () => assert.fail('no kept branch to read'),
      resolveRewindCommits: async () => assert.fail('no commit to resolve'),
      config: config(openOrders),
      claims: () => assert.fail('no claim host to reach'),
      queue: () => assert.fail('no queue to read'),
      serve: async () => assert.fail('no serve here'),
      brew: async () => assert.fail('no brew here'),
      watch: async () => assert.fail('no watch here'),
      resume: async () => assert.fail('no session to resume'),
      applyEffects: async () => [],
      driverRuns: () => true,
      setupProblems: async () => [],
      init: async () => assert.fail('no init here'),
      version: () => assert.fail('no version here'),
      env: {},
    } satisfies CliContext);
  const order = (number: number): void => {
    const log = createCommandLog({ store, recipes });
    for (const command of [
      { kind: 'order', batchId: `${number}-1`, order: { issue: number } },
      { kind: 'route', batchId: `${number}-1`, recipe: 'half', reason: 'label', source: 'label' },
    ] as const) {
      assert.equal(log.issue(command, t0).kind, 'accepted', JSON.stringify(command));
    }
  };
  const because = "1 order is open, the Brewery's openOrders; pausing another order frees one";

  it('names each order that waits for a slot after continue --all, in the order of their batches', async () => {
    for (const number of [7, 5, 6]) order(number);
    assert.equal((await run(['pause', '--all'], 1)).exitCode, 0);
    assert.deepStrictEqual(await run(['continue', '--all'], 1), {
      exitCode: 0,
      stdout: `The Brewery continues; #5 waits for a slot; #6 waits for a slot: ${because}\n`,
      stderr: '',
    });
  });

  it('counts no order that waits for a slot as still brewing in the wind-down line of status', async () => {
    for (const number of [1, 2]) order(number);
    assert.equal((await run(['pause', '2'], 1)).exitCode, 0);
    assert.equal((await run(['continue', '2'], 1)).exitCode, 0);
    const winding = createCommandLog({ store, recipes }).issue(windDownCommand(), t0);
    assert.equal(winding.kind, 'accepted');
    assert.match((await run(['status'], 1)).stdout, /^winding down: 1 batch still brewing,/);
  });

  it('says nothing of a slot when it continues a Stuck order, which waits for a person', async () => {
    order(1);
    order(2);
    const log = createCommandLog({ store, recipes });
    const stuck: Command[] = [
      {
        kind: 'record',
        event: eventBuilders['step.started']({
          at: t0.toISOString(),
          batchId: '2-1',
          stepId: 'plan',
        }),
      },
      {
        kind: 'finish',
        batchId: '2-1',
        stepId: 'plan',
        attempt: 1,
        ending: { kind: 'blocked', blockerKind: 'environment', summary: 'CI is down' },
      },
    ];
    for (const command of stuck) assert.equal(log.issue(command, t0).kind, 'accepted');
    assert.equal(log.state().batches.get('2-1')?.lane.kind, 'stuck');
    assert.equal((await run(['pause', '2'], 1)).exitCode, 0);
    assert.equal((await run(['continue', '2'], 1)).stdout, '#2 continues\n');
  });

  it('names only the order it continues, though an earlier continue waits too', async () => {
    for (const number of [1, 2, 3]) order(number);
    assert.equal((await run(['pause', '2'], 1)).exitCode, 0);
    assert.equal((await run(['pause', '3'], 1)).exitCode, 0);
    assert.equal(
      (await run(['continue', '2'], 1)).stdout,
      `#2 continues; #2 waits for a slot: ${because}\n`,
    );
    assert.equal(
      (await run(['continue', '3'], 1)).stdout,
      `#3 continues; #3 waits for a slot: ${because}\n`,
    );
  });
});
