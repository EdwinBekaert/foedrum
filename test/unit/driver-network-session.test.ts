// An outage around a session: a person's session that opens after it ends the wait, and a worktree
// that cannot be made again for it keeps the session for the next try. An in-memory store, a clock
// the test moves, fake worktrees and the scripted runner. Design: docs/design/engine/drivers.md.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import { type Driver, type DriverOptions, openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { type Behaviour, behave, fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';
import { claude, id } from '../helpers/session-events.ts';

const t0 = new Date('2026-12-22T13:00:00.000Z');
const at = (seconds: number): Date => new Date(t0.getTime() + seconds * 1000);
const noAnswer = 'GitHub did not answer within 30000 ms';
const noHost = 'git worktree add failed: git fetch failed: ssh: Could not resolve hostname x';
const recipes = fakeRecipes({
  porter: fakeRecipe({ steps: ['plan'], interactive: ['plan'] }),
  stout: fakeRecipe({ steps: ['plan'], maxAttempts: 3 }),
});

describe('an outage around a session (#2131)', () => {
  let store: EventStore;
  let now: Date;
  let intake: CommandLog;
  const drivers: Driver[] = [];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    now = t0;
    intake = createCommandLog({ store, recipes });
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
  });

  const order = (recipe: string): void => {
    for (const command of [
      { kind: 'order', batchId: 'b1', order: { issue: 1 } },
      { kind: 'route', batchId: 'b1', recipe, reason: 'label', source: 'label' },
    ] as const) {
      const decision = intake.issue(command, now);
      assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    }
  };
  const open = async (
    options: Pick<DriverOptions, 'runner'> & Partial<DriverOptions>,
  ): Promise<Driver> => {
    const driver = await openDriver({
      store,
      recipes,
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      ...options,
    });
    drivers.push(driver);
    return driver;
  };
  const tickAt = async (driver: Driver, ...moments: number[]): Promise<void> => {
    for (const moment of moments) {
      now = at(moment);
      await driver.tick();
    }
  };

  /** The marks after an hour of failed preparations, then a try that runs on as `then` gives. */
  const marksOfASession = async (then: () => Behaviour): Promise<string[]> => {
    let down = true;
    order('porter');
    const runner = fakeBrewerRunner(() => (down ? behave.cannotStart(noAnswer) : then()));
    const driver = await open({ runner, sessions: true });
    await tickAt(driver, 0, 30, 90, 210, 450, 930, 1530, 2130, 2730, 3330, 3930);
    down = false;
    await tickAt(driver, 4530, 4560);
    return store
      .eventsAfter(0)
      .map(({ event }) => event.type)
      .filter((type) => type === 'batch.failing' || type === 'batch.recovered');
  };

  // An open session shows no turn and no setup, as the interactive runner reports it.
  it("clears the mark once a person's session is open", async () => {
    const marks = await marksOfASession(() =>
      behave.hang({ lastProgressAt: now, turnsWithoutProgress: 0 }),
    );
    assert.deepStrictEqual(marks, ['batch.failing', 'batch.recovered']);
  });

  // The interactive runner reports no progress before the brewer is prepared.
  it("keeps the mark while a person's session is still being prepared", async () => {
    assert.deepStrictEqual(await marksOfASession(behave.lost), ['batch.failing']);
  });

  it('resumes an overrun session once its worktree can be made again after an outage', async () => {
    let down = true;
    order('stout');
    const runner = fakeBrewerRunner(
      ({ ref }) =>
        ref.attempt === 1
          ? behave.exceedBudget(81)
          : behave.hang({ lastProgressAt: t0, turnsWithoutProgress: 0 }),
      {
        session: () => ({ sessionId: id(0), model: claude.model, claudeVersion: claude.version }),
      },
    );
    const manager = fakeWorktrees({ refuseRecreate: () => (down ? noHost : undefined) });
    const driver = await open({
      runner,
      worktrees: [{ repo: 'acme/app', base: 'origin/main', manager }],
      sessionId: () => id(0),
      resumes: () => false,
    });
    await tickAt(driver, 0);
    down = false;
    await tickAt(driver, 30);

    const events = store.eventsAfter(0).map(({ event }) => event);
    assert.deepStrictEqual(
      events.flatMap((event) =>
        event.type === 'step.finished' && event.outcome.kind === 'failed'
          ? [[event.attempt, event.outcome.retryable, event.outcome.unreachable === true]]
          : [],
      ),
      [
        [1, true, false],
        [2, true, true],
      ],
    );
    assert.deepStrictEqual(
      events.flatMap((event) =>
        event.type === 'step.started' ? [[event.attempt, event.session?.resumes]] : [],
      ),
      [
        [1, undefined],
        [2, undefined],
        [3, id(0)],
      ],
    );
    assert.equal(intake.state().batches.get('b1')?.lane.kind, 'brewing');
  });
});
