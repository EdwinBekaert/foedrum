// What a stocktake batch does on the driver when its machine cannot do what the order needs
// (#1888): no source for the order's text, a clone that cannot tell its base's tip, one that needs
// no fetch, and a recorded commit that no clone or remote holds any more. The real default recipe
// on fake worktrees and a runner that starts nothing: no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { AttemptRef } from '../../src/engine/attempt-key.ts';
import type { BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import {
  type Driver,
  type DriverNotice,
  type DriverOptions,
  openDriver,
} from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';

const now = new Date('2026-12-15T12:00:00.000Z');
const TIP = '1'.repeat(40);

const recipes = (() => {
  const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  return loaded.recipes;
})();

describe('a stocktake batch on a machine that cannot do what its order needs (#1888)', () => {
  let store: EventStore;
  const drivers: Driver[] = [];
  const started: AttemptRef[] = [];
  const notices: DriverNotice[] = [];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    const log = createCommandLog({ store, recipes });
    log.issue({ kind: 'order', batchId: 'b1', order: { issue: 1 } }, now);
    const route = {
      kind: 'route',
      batchId: 'b1',
      recipe: 'stocktake',
      reason: 'label',
      source: 'label',
    } as const;
    assert.equal(log.issue(route, now).kind, 'accepted');
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
    started.length = 0;
    notices.length = 0;
  });

  const runner: BrewerRunner = {
    start: ({ ref }) => {
      started.push(ref);
      return { ended: new Promise(() => {}), stop: () => {} };
    },
    progress: () => undefined,
  };

  const open = async (options: Partial<DriverOptions>, source = true) => {
    const driver = await openDriver({
      store,
      runner,
      recipes,
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      reads: () => true,
      ...(source
        ? { stocktake: { orderText: async () => 'acme/web\n', earlierText: async () => undefined } }
        : {}),
      report: (notice) => notices.push(notice),
      ...options,
    });
    drivers.push(driver);
    return driver;
  };

  const failures = () =>
    notices.flatMap((notice) => (notice.kind === 'batch_failed' ? [String(notice.error)] : []));

  it('starts no attempt when the driver has no source for the order, and says so', async () => {
    const web = fakeWorktrees({ baseTip: () => TIP });
    const driver = await open(
      { worktrees: [{ repo: 'acme/web', base: 'origin/main', manager: web }] },
      false,
    );
    await driver.drive();
    assert.deepEqual(started, []);
    assert.match(failures().join('\n'), /no source for the order of the stocktake batch b1/);
  });

  it('starts no attempt when the clone cannot tell the tip of its base, and says so', async () => {
    const { baseTip: _unread, ...cannotTell } = fakeWorktrees({ baseTip: () => TIP });
    const driver = await open({
      worktrees: [{ repo: 'acme/web', base: 'origin/main', manager: cannotTell }],
    });
    await driver.drive();
    assert.deepEqual(started, []);
    assert.equal(failures().length, 1, JSON.stringify(notices));
  });

  it('records the tip of a clone that has nothing to fetch, and starts the six Stocktakers', async () => {
    const { fetch: _unfetched, ...noFetch } = fakeWorktrees({ baseTip: () => TIP });
    const driver = await open({
      worktrees: [{ repo: 'acme/web', base: 'origin/main', manager: noFetch }],
    });
    await driver.drive();
    assert.equal(started.length, 6);
    assert.deepEqual(failures(), []);
  });

  it('fails an attempt for good with one line when no clone or remote holds the recorded commit', async () => {
    const web = fakeWorktrees({ baseTip: () => TIP });
    const gone = { ...web, fromCommit: async () => ({ kind: 'gone' as const }) };
    const driver = await open({
      worktrees: [{ repo: 'acme/web', base: 'origin/main', manager: gone }],
    });
    await driver.drive();
    assert.deepEqual(started, []);
    const failed = store
      .eventsAfter(0)
      .flatMap(({ event }) =>
        event.type === 'step.finished' && event.outcome.kind === 'failed' ? [event.outcome] : [],
      );
    assert.equal(failed.length, 1, JSON.stringify(failed));
    assert.equal(failed[0]?.retryable, false);
    assert.match(failed[0]?.reason ?? '', new RegExp(`${TIP}.*no clone`));
    assert.equal(driver.state().batches.get('b1')?.lane.kind, 'stuck');
  });
});
