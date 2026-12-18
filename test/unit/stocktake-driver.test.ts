// A stocktake batch on the driver (#1888): every attempt reads the named repository at the base tip
// recorded when the batch started, never at the base as it stands when the attempt starts, so the
// group never reads different commits; a body that names lenses runs only those, and the sceptic
// still follows; a repository the Brewery does not list stops the batch with one line before any
// attempt starts. The real default recipe on a fake runner and fake worktrees: no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type AttemptRef, attemptKey } from '../../src/engine/attempt-key.ts';
import type { AttemptEnd, AttemptStart, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { type Driver, type DriverOptions, openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { type FakeWorktrees, fakeWorktrees } from '../helpers/fake-worktrees.ts';

const now = new Date('2026-12-15T12:00:00.000Z');
const FIRST = '1'.repeat(40);
const LATER = '2'.repeat(40);
const LENS_STEPS = [
  'correctness',
  'security',
  'design-conformance',
  'test-design',
  'necessity',
  'cross-platform',
];
const succeeded: Ending = {
  kind: 'succeeded',
  output: { status: 'done', summary: 'Done', assumptions: [] },
};

const recipes = (() => {
  const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  return loaded.recipes;
})();

/** A runner whose attempts run until the test ends them. */
const handRunner = () => {
  const running = new Map<string, (end: AttemptEnd) => void>();
  const started: AttemptRef[] = [];
  const runner: BrewerRunner = {
    start: ({ ref }: AttemptStart) => {
      started.push(ref);
      const key = attemptKey.encode(ref);
      const ended = new Promise<AttemptEnd>((resolve) => running.set(key, resolve));
      return {
        ended,
        stop: () => {
          running.get(key)?.({ ending: { kind: 'cancelled' } });
          running.delete(key);
        },
      };
    },
    progress: (ref) =>
      running.has(attemptKey.encode(ref))
        ? { lastProgressAt: now, turnsWithoutProgress: 0 }
        : undefined,
  };
  const end = (ref: AttemptRef, ending: Ending = succeeded): void => {
    const key = attemptKey.encode(ref);
    const resolve = running.get(key);
    assert.ok(resolve, `${key} runs`);
    running.delete(key);
    resolve({ ending });
  };
  return { runner, started, end };
};

const attempt = (stepId: string, number = 1): AttemptRef => ({
  batchId: 'b1',
  stepId,
  attempt: number,
});

/** The commits a fake manager was asked to read, in the order it was asked, however it was asked. */
const commitsRead = (manager: FakeWorktrees): string[] =>
  manager.calls.flatMap((call) => {
    switch (call.kind) {
      case 'create':
        return [call.base];
      case 'fromCommit':
        return [call.sha];
      case 'recreate':
        return [call.commit];
      case 'checkout':
        return [call.target.kind === 'new' ? call.target.base : call.target.commit];
      case 'clean':
        return [];
      default: {
        const unknown: never = call;
        throw new Error(`Unknown call ${JSON.stringify(unknown)}`);
      }
    }
  });

describe('a stocktake batch on the driver (#1888)', () => {
  let store: EventStore;
  let intake: CommandLog;
  const drivers: Driver[] = [];
  /** The tip of every base, as the clone has it now. */
  let tip: string;
  let app: FakeWorktrees;
  let web: FakeWorktrees;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    intake = createCommandLog({ store, recipes });
    tip = FIRST;
    app = fakeWorktrees({ root: 'app-attempts', baseTip: () => tip });
    web = fakeWorktrees({ root: 'web-attempts', baseTip: () => tip });
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
  });

  /** The Brewery issue 1, ordered and routed to the stocktake recipe by its label. */
  const order = (): void => {
    assert.equal(
      intake.issue({ kind: 'order', batchId: 'b1', order: { issue: 1 } }, now).kind,
      'accepted',
    );
    const route = {
      kind: 'route',
      batchId: 'b1',
      recipe: 'stocktake',
      reason: 'label',
      source: 'label',
    } as const;
    const routed = intake.issue(route, now);
    assert.equal(routed.kind, 'accepted', JSON.stringify(routed));
  };

  const open = async (body: string, options: Partial<DriverOptions> = {}) => {
    const hand = handRunner();
    const driver = await openDriver({
      store,
      runner: hand.runner,
      recipes,
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      reads: () => true,
      stocktake: { orderText: async () => body, earlierText: async () => undefined },
      worktrees: [
        { repo: 'acme/app', base: 'origin/main', manager: app },
        { repo: 'acme/web', base: 'origin/main', manager: web },
      ],
      ...options,
    });
    drivers.push(driver);
    return { driver, ...hand };
  };

  const finishedOutcomes = () =>
    store
      .eventsAfter(0)
      .flatMap(({ event }) => (event.type === 'step.finished' ? [event.outcome] : []));

  it('reads the named repository at the tip recorded when the batch started, whatever the base moves to', async () => {
    order();
    const { driver, started, end } = await open('acme/web\n');
    await driver.drive();
    assert.deepEqual(
      started.map(({ stepId }) => stepId).sort(),
      [...LENS_STEPS].sort(),
      'the six lens steps start side by side',
    );
    // The base moves while the group runs: nothing after this reads it.
    tip = LATER;
    for (const stepId of LENS_STEPS) end(attempt(stepId));
    await driver.drive();
    assert.ok(
      started.some(({ stepId }) => stepId === 'refute'),
      'the sceptic follows the group',
    );
    const read = commitsRead(web);
    assert.ok(read.length >= LENS_STEPS.length + 1, `${read.length} reads`);
    assert.ok(
      read.every((commit) => commit === FIRST),
      `every step reads ${FIRST}: ${read.join(', ')}`,
    );
  });

  it('reads the repository the order names and no other', async () => {
    order();
    const { driver } = await open('acme/web\n');
    await driver.drive();
    assert.deepEqual(commitsRead(app), []);
    assert.ok(commitsRead(web).length > 0);
  });

  it('reads the recorded commit again for a retry after the base moved', async () => {
    order();
    const { driver, started, end } = await open('acme/web\n');
    await driver.drive();
    tip = LATER;
    end(attempt('security'), { kind: 'failed', retryable: true, reason: 'claude crashed' });
    await driver.drive();
    assert.ok(
      started.some(({ stepId, attempt: number }) => stepId === 'security' && number === 2),
      'security runs again',
    );
    const read = commitsRead(web);
    assert.ok(
      read.every((commit) => commit === FIRST),
      read.join(', '),
    );
  });

  it('reads the recorded commit too in a Brewery of one repository', async () => {
    order();
    const { driver, started, end } = await open('acme/web\n', {
      worktrees: [{ repo: 'acme/web', base: 'origin/main', manager: web }],
    });
    await driver.drive();
    tip = LATER;
    for (const stepId of LENS_STEPS) end(attempt(stepId));
    await driver.drive();
    assert.ok(
      started.some(({ stepId }) => stepId === 'refute'),
      'the sceptic follows the group',
    );
    const read = commitsRead(web);
    assert.ok(read.length >= LENS_STEPS.length + 1, `${read.length} reads`);
    assert.ok(
      read.every((commit) => commit === FIRST),
      read.join(', '),
    );
  });

  it('runs only the lenses the body names, then the sceptic, and leaves the other steps out', async () => {
    order();
    const { driver, started, end } = await open('acme/web\nlenses: design-conformance\n');
    await driver.drive();
    assert.deepEqual(
      started.map(({ stepId }) => stepId),
      ['design-conformance'],
    );
    end(attempt('design-conformance'));
    await driver.drive();
    assert.deepEqual(
      started.map(({ stepId }) => stepId),
      ['design-conformance', 'refute'],
    );
    const skipped = driver.state().batches.get('b1')?.skipped;
    assert.deepEqual(
      LENS_STEPS.filter((stepId) => skipped?.has(stepId) === true).sort(),
      LENS_STEPS.filter((stepId) => stepId !== 'design-conformance').sort(),
    );
  });

  it('runs every lens when the body names none', async () => {
    order();
    const { driver, started } = await open('acme/web\n\nTake stock before the release.\n');
    await driver.drive();
    assert.equal(started.length, LENS_STEPS.length);
  });

  it('stops a repository the Brewery does not list with one line, before any attempt starts', async () => {
    order();
    const { driver, started } = await open('acme/other\n');
    await driver.drive();
    assert.deepEqual(started, []);
    assert.deepEqual([commitsRead(app), commitsRead(web)], [[], []]);
    const lane = driver.state().batches.get('b1')?.lane;
    assert.equal(lane?.kind, 'stuck', JSON.stringify(lane));
    const failed = finishedOutcomes().flatMap((outcome) =>
      outcome.kind === 'failed' ? [outcome] : [],
    );
    assert.equal(failed.length, 1, JSON.stringify(finishedOutcomes()));
    assert.match(failed[0]?.reason ?? '', /acme\/other/);
    assert.doesNotMatch(failed[0]?.reason ?? '', /[\r\n]/);
    assert.equal(failed[0]?.retryable, false);
  });
});
