// A batch that waits, in the driver's effects pass (docs/design/engine/drivers.md): it gets its
// status comment and nothing else, from the driver that may take it. An in-memory store and fakes.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createCommandLog } from '../../src/engine/command-log.ts';
import {
  type Driver,
  type DriverNotice,
  type DriverOptions,
  openDriver,
} from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { statusEffects } from '../../src/engine/status-comment.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { shownComment } from '../helpers/shown-comment.ts';

const minute = 60_000;
const t0 = new Date('2026-11-06T12:00:00.000Z');
const recipes = fakeRecipes({ pint: fakeRecipe({ steps: ['plan'] }) });
const key = (batchId: string, effect: string): string => JSON.stringify([batchId, effect]);

describe("the driver's effects pass over a batch that waits", () => {
  let store: EventStore;
  let now: Date;
  const drivers: Driver[] = [];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    now = t0;
    const log = createCommandLog({ store, recipes });
    for (const [batchId, issue] of [
      ['b1', 1],
      ['b2', 2],
    ] as const) {
      assert.equal(log.issue({ kind: 'order', batchId, order: { issue } }, now).kind, 'accepted');
    }
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
  });

  const heldByAnother = (batchId: string): void => {
    store.withTransaction((tx) =>
      tx.putBatchLease({
        batchId,
        owner: 'other',
        expiresAt: new Date(t0.getTime() + 60 * minute),
      }),
    );
  };

  /** A driver whose `holds` lets no batch be, as of each batch that waits. */
  const open = async (options: Partial<DriverOptions>): Promise<Driver> => {
    const driver = await openDriver({
      store,
      runner: { start: () => assert.fail('no attempt starts'), progress: () => undefined },
      recipes,
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      holds: () => false,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      ...options,
    });
    drivers.push(driver);
    return driver;
  };

  it('applies the effect that says so, and none of its other effects or records', async () => {
    heldByAnother('b2');
    const applied: string[] = [];
    let asked = 0;
    const target = {
      find: async () => undefined,
      apply: async (effect: string) => {
        applied.push(effect);
        return null;
      },
    };
    const driver = await open({
      effects: {
        due: (_state, batchId) => [{ batchId, effect: 'push' }],
        target,
        recorded: () => {
          asked++;
          return [];
        },
      },
      waiting: {
        waits: () => true,
        effects: { due: (_state, batchId) => [{ batchId, effect: 'said' }], target },
      },
    });

    await driver.applyEffects();

    assert.deepStrictEqual(applied, [key('b1', 'said')]);
    assert.equal(asked, 0);
  });

  it('says that its comment cannot be worked out, but not of a batch another driver holds', async () => {
    heldByAnother('b2');
    const notices: DriverNotice[] = [];
    const driver = await open({
      waiting: {
        waits: () => true,
        effects: {
          due: () => {
            throw new Error('the comment does not render');
          },
          target: { find: async () => undefined, apply: async () => null },
        },
      },
      effects: { due: () => [], target: { find: async () => undefined, apply: async () => null } },
      report: (notice) => notices.push(notice),
    });

    await driver.applyEffects();

    assert.deepStrictEqual(
      notices.map((notice) => [notice.kind, 'batchId' in notice ? notice.batchId : undefined]),
      [['batch_effects_failed', 'b1']],
    );
  });

  it('edits its status comment to say why it waits now', async () => {
    let why = 'no such clone';
    const { comments, shown } = shownComment();
    const status = statusEffects({
      brewery: 'acme/brewery',
      comments,
      recipes,
      clock: () => now,
      unread: () => ({ commit: '3'.repeat(40), why }),
    });
    const driver = await open({
      takes: (batchId) => batchId === 'b1',
      effects: { due: () => [], target: status.target },
      waiting: { waits: () => true, effects: status },
    });
    await driver.applyEffects();
    assert.match(shown(), /cannot be read: no such clone/);

    why = 'the disk is full';
    // Past the minute between two revisions of one comment.
    now = new Date(t0.getTime() + 2 * minute);
    await driver.applyEffects();

    assert.match(shown(), /cannot be read: the disk is full/);
  });
});
