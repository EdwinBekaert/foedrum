// The driver's cleanup of ended batches (docs/design/engine/drivers.md): what it makes of the
// leases it reads before it cleans one. An in-memory store and a cleaner that only notes its calls.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { type Driver, type DriverNotice, openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';

const now = new Date('2026-11-06T12:00:00.000Z');
const recipes = fakeRecipes({ pint: fakeRecipe({ steps: ['plan'] }) });

describe("the driver's cleanup of an ended batch", () => {
  let store: EventStore;
  let driver: Driver | undefined;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
  });
  afterEach(() => {
    driver?.close();
    store.close();
  });

  it('cleans it though a live lease names no attempt (regression test)', async () => {
    const log = createCommandLog({ store, recipes });
    const order = { kind: 'order', batchId: 'b1', order: { issue: 1 } } as const;
    assert.equal(log.issue(order, now).kind, 'accepted');
    const cleaned: (string | undefined)[] = [];
    const notices: DriverNotice[] = [];
    // The store writes no such key, so its reading of the leases is given one.
    const foreign = {
      attemptKey: 'no attempt',
      owner: 'other',
      expiresAt: new Date(now.getTime()),
    };
    const leasing: EventStore = {
      ...store,
      currentLeases: (when) => [...store.currentLeases(when), foreign],
    };
    driver = await openDriver({
      store: leasing,
      runner: { start: () => assert.fail('no attempt starts'), progress: () => undefined },
      recipes,
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      report: (notice) => notices.push(notice),
      alsoCleans: [
        {
          root: 'settings',
          clean: async (_, { batchId }: { batchId?: string }) => {
            cleaned.push(batchId);
            return { done: [], kept: [], failed: [] };
          },
        },
      ],
    });
    const cancel = { kind: 'cancel', batchId: 'b1', by: 'ada', via: 'terminal' } as const;
    assert.equal(log.issue(cancel, now).kind, 'accepted');
    cleaned.length = 0;
    await driver.drive();
    await driver.cleaning();
    assert.deepStrictEqual(cleaned, ['b1']);
    assert.deepStrictEqual(
      notices.map((notice) => notice.kind),
      ['cleaned'],
    );
  });
});
