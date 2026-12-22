// When a driver's wait for GitHub ends without a try that ended: the brewer of a try was prepared,
// a step that runs no brewer started, or a person paused or cancelled the batch. An in-memory
// store, a clock the test moves, fake worktrees and the scripted runner.
// Design: docs/design/engine/drivers.md.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import { type Driver, type DriverOptions, openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { AttemptProgress } from '../../src/engine/supervisor.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { type Behaviour, behave, fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';
import { continueCommand, pauseCommand } from '../helpers/pause-commands.ts';

const t0 = new Date('2026-12-22T13:00:00.000Z');
const at = (seconds: number): Date => new Date(t0.getTime() + seconds * 1000);
const noAnswer = 'GitHub did not answer within 30000 ms';
const noHost = 'git fetch failed: ssh: Could not resolve hostname github.com';
const recipes = fakeRecipes({ pint: fakeRecipe({ steps: ['plan'] }) });

describe('a wait for GitHub that ends before its try does (#2131)', () => {
  let store: EventStore;
  let now: Date;
  let intake: CommandLog;
  const drivers: Driver[] = [];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    now = t0;
    intake = createCommandLog({ store, recipes });
    accept({ kind: 'order', batchId: 'b1', order: { issue: 1 } });
    accept({ kind: 'route', batchId: 'b1', recipe: 'pint', reason: 'label', source: 'label' });
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
  });

  const accept = (command: Parameters<CommandLog['issue']>[0]): void => {
    const decision = intake.issue(command, now);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  /** A driver whose attempts play what `play` gives, and the second of each try at a worktree. */
  const open = async (
    play: () => Behaviour,
    refuse: () => string | undefined,
    options: Pick<DriverOptions, 'brews'> = {},
  ) => {
    const tries: number[] = [];
    const manager = fakeWorktrees({
      refuse: () => {
        tries.push((now.getTime() - t0.getTime()) / 1000);
        return refuse();
      },
    });
    const driver = await openDriver({
      store,
      runner: fakeBrewerRunner(() => play()),
      recipes,
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      worktrees: [{ repo: 'acme/app', base: 'origin/main', manager }],
      ...options,
    });
    drivers.push(driver);
    return { driver, tries };
  };
  const tickAt = async (driver: Driver, ...moments: number[]): Promise<void> => {
    for (const moment of moments) {
      now = at(moment);
      await driver.tick();
    }
  };
  const marks = (): string[] =>
    store
      .eventsAfter(0)
      .map(({ event }) => event.type)
      .filter((type) => type === 'batch.failing' || type === 'batch.recovered');

  /** The marks after an hour of failed preparations, then a try that runs on showing `progress`. */
  const marksOnceRunning = async (progress: Partial<AttemptProgress>): Promise<string[]> => {
    let down = true;
    const play = (): Behaviour =>
      down
        ? {
            kind: 'settle',
            facts: {
              exit: { kind: 'unstartable', reason: noAnswer },
              outDoc: undefined,
              denials: 0,
              deniedTools: [],
              turns: 0,
            },
          }
        : behave.hang({ lastProgressAt: t0, turnsWithoutProgress: 0, ...progress });
    const { driver } = await open(play, () => undefined);
    await tickAt(driver, 0, 30, 90, 210, 450, 930, 1530, 2130, 2730, 3330, 3930);
    assert.deepStrictEqual(marks(), ['batch.failing']);
    down = false;
    await tickAt(driver, 4530, 4560, 4590);
    return marks();
  };

  it('clears the mark once claude runs', async () => {
    assert.deepStrictEqual(await marksOnceRunning({ turn: 1 }), [
      'batch.failing',
      'batch.recovered',
    ]);
  });

  it("clears the mark once the repository's setup runs", async () => {
    assert.deepStrictEqual(await marksOnceRunning({ settingUp: true }), [
      'batch.failing',
      'batch.recovered',
    ]);
  });

  it('keeps the mark while the try still prepares its brewer', async () => {
    assert.deepStrictEqual(await marksOnceRunning({}), ['batch.failing']);
  });

  it('clears the mark once a step that runs no brewer starts', async () => {
    let down = true;
    const { driver } = await open(
      () => behave.hang({ lastProgressAt: t0, turnsWithoutProgress: 0 }),
      () => (down ? noHost : undefined),
      { brews: () => false },
    );
    await tickAt(driver, 0, 30, 90, 210, 450, 930, 1530, 2130, 2730, 3330, 3930);
    assert.deepStrictEqual(marks(), ['batch.failing']);
    down = false;
    await tickAt(driver, 4530);
    assert.deepStrictEqual(marks(), ['batch.failing', 'batch.recovered']);
  });

  it('marks no batch that was cancelled during a wait, an hour on', async () => {
    const { driver, tries } = await open(
      () => behave.succeed(),
      () => noHost,
    );
    await tickAt(driver, 0);
    accept({ kind: 'cancel', batchId: 'b1', by: 'ada', via: 'terminal' });
    await tickAt(driver, 30, 1800, 3630, 3660);
    assert.deepStrictEqual(tries, [0]);
    assert.deepStrictEqual(marks(), []);
  });

  it('tries at once, and waits short again, after a pause ended', async () => {
    const { driver, tries } = await open(
      () => behave.succeed(),
      () => noHost,
    );
    await tickAt(driver, 0, 30);
    accept(pauseCommand());
    await tickAt(driver, 40);
    accept(continueCommand());
    // Without the pause, the next try would be at 90 s.
    await tickAt(driver, 50, 60, 80);
    assert.deepStrictEqual(tries, [0, 30, 50, 80]);
  });
});
