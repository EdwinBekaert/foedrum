// The driver's effects pass (docs/design/engine/drivers.md): what it keeps between two effects of
// one batch, and what becomes of an effect it gave up. An in-memory store and a fake target.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { releaseBatch } from '../../src/engine/batch-leases.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import {
  type Driver,
  type DriverNotice,
  type DriverOptions,
  openDriver,
} from '../../src/engine/driver.ts';
import type { EffectKey, EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';

const minute = 60_000;
const leaseMs = 5 * minute;
const t0 = new Date('2026-11-06T12:00:00.000Z');
const recipes = fakeRecipes({ pint: fakeRecipe({ steps: ['plan', 'implement'] }) });
const succeeded: Ending = {
  kind: 'succeeded',
  output: { status: 'done', summary: 'Done', assumptions: [] },
};
/** Two effects for every batch named, in this order. */
const twoEach =
  (...batchIds: string[]) =>
  (_state: unknown, batchId: string): EffectKey[] =>
    batchIds.includes(batchId)
      ? [
          { batchId, effect: 'first' },
          { batchId, effect: 'second' },
        ]
      : [];
const key = (batchId: string, effect: string): string => JSON.stringify([batchId, effect]);

describe("the driver's effects pass", () => {
  let store: EventStore;
  let log: CommandLog;
  let now: Date;
  const drivers: Driver[] = [];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
    now = t0;
    for (const [batchId, issue] of [
      ['b1', 1],
      ['b2', 2],
    ] as const) {
      const accept = (command: Parameters<CommandLog['issue']>[0]): void =>
        assert.equal(log.issue(command, now).kind, 'accepted', JSON.stringify(command));
      accept({ kind: 'order', batchId, order: { issue } });
      accept({ kind: 'route', batchId, recipe: 'pint', reason: 'label', source: 'label' });
      const ref = { batchId, stepId: 'plan', attempt: 1 };
      const event = eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref });
      accept({ kind: 'record', event });
      accept({ kind: 'finish', ...ref, ending: succeeded });
      // Held by this driver's owner, so it holds both from its start.
      store.withTransaction((tx) =>
        tx.putBatchLease({ batchId, owner: 'cellar', expiresAt: new Date(t0.getTime() + leaseMs) }),
      );
    }
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
  });

  const open = async (options: Partial<DriverOptions>): Promise<Driver> => {
    const driver = await openDriver({
      store,
      runner: { start: () => assert.fail('no attempt starts'), progress: () => undefined },
      recipes,
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      leaseMs,
      ...options,
    });
    drivers.push(driver);
    return driver;
  };

  it('leaves a waiting batch it does not take unleased, with nothing applied', async () => {
    for (const batchId of ['b1', 'b2']) {
      store.withTransaction((tx) => releaseBatch(tx, batchId, 'cellar'));
    }
    const applied: string[] = [];
    const target = {
      find: async () => undefined,
      apply: async (effect: string) => {
        applied.push(effect);
        return null;
      },
    };
    const driver = await open({
      takes: (batchId) => batchId === 'b2',
      holds: () => false,
      // A waiting batch gets these in place of the driver's own effects, which here are none.
      effects: { due: () => [], target },
      waiting: {
        waits: () => true,
        effects: { due: (_state, batchId) => [{ batchId, effect: 'said' }], target },
      },
    });
    await driver.applyEffects();
    assert.deepStrictEqual(applied, [key('b2', 'said')]);
    assert.deepStrictEqual(
      store.batchLeases(now).map((lease) => lease.batchId),
      ['b2'],
    );
    // A held batch's lease would be renewed for as long as the driver runs.
    assert.deepStrictEqual(driver.held(), []);
  });

  it("applies a waiting batch's running action only once the batch no longer waits", async () => {
    const actionRecipes = fakeRecipes({
      pint: fakeRecipe({ steps: ['plan', 'implement'] }),
      ale: fakeRecipe({ steps: ['open'], actions: { open: 'openPullRequest' }, pullRequests: [] }),
    });
    log = createCommandLog({ store, recipes: actionRecipes });
    const ref = { batchId: 'b3', stepId: 'open', attempt: 1 };
    for (const command of [
      { kind: 'order', batchId: 'b3', order: { issue: 3 } },
      { kind: 'route', batchId: 'b3', recipe: 'ale', reason: 'label', source: 'label' },
      {
        kind: 'record',
        event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref }),
      },
    ] as const) {
      assert.equal(log.issue(command, now).kind, 'accepted', JSON.stringify(command));
    }
    const applied: string[] = [];
    const target = {
      find: async () => undefined,
      apply: async (effect: string) => {
        applied.push(effect);
        return null;
      },
    };
    let waits = true;
    const driver = await open({
      recipes: actionRecipes,
      waiting: {
        waits: (batchId) => waits && batchId === 'b3',
        effects: { due: (_state, batchId) => [{ batchId, effect: 'said' }], target },
      },
      actions: {
        due: () => [{ batchId: 'b3', effect: 'push' }],
        target,
        ending: () => ({
          kind: 'succeeded',
          output: { pullRequest: 'https://github.com/acme/api/pull/12' },
        }),
      },
    });
    await driver.applyEffects();
    assert.deepStrictEqual(applied, [key('b3', 'said')]);
    waits = false;
    await driver.applyEffects();
    assert.deepStrictEqual(applied, [key('b3', 'said'), key('b3', 'push')]);
  });

  it('renews every lease it holds before each effect (regression test)', async () => {
    // What is left of each batch's lease as each effect is applied, which then takes a minute.
    const left: [string, number][][] = [];
    const driver = await open({
      effects: {
        due: twoEach('b1'),
        target: {
          find: async () => undefined,
          apply: async () => {
            left.push(
              store
                .batchLeases(now)
                .map((lease): [string, number] => [
                  lease.batchId,
                  lease.expiresAt.getTime() - now.getTime(),
                ])
                .sort(),
            );
            now = new Date(now.getTime() + minute);
            return null;
          },
        },
      },
    });
    now = new Date(t0.getTime() + minute);
    await driver.applyEffects();
    const full: [string, number][] = [
      ['b1', leaseMs],
      ['b2', leaseMs],
    ];
    assert.deepStrictEqual(left, [full, full]);
  });

  it('applies no further effect of a batch it lost during the pass (regression test)', async () => {
    const applied: string[] = [];
    const notices: DriverNotice[] = [];
    const driver = await open({
      effects: {
        due: twoEach('b1', 'b2'),
        target: {
          find: async () => undefined,
          apply: async (effect) => {
            applied.push(effect);
            if (effect === key('b1', 'first')) {
              store.withTransaction((tx) =>
                tx.putBatchLease({
                  batchId: 'b1',
                  owner: 'other',
                  expiresAt: new Date(t0.getTime() + 60 * minute),
                }),
              );
            }
            return null;
          },
        },
      },
      report: (notice) => notices.push(notice),
    });
    await driver.applyEffects();
    assert.deepStrictEqual(applied, [key('b1', 'first'), key('b2', 'first'), key('b2', 'second')]);
    assert.deepStrictEqual(driver.held(), ['b2']);
    assert.deepStrictEqual(
      notices.map((notice) => notice.kind),
      ['batch_lost'],
    );
  });

  it('fails an effect the ledger refuses, since another writer recorded it (regression test)', async () => {
    const notices: DriverNotice[] = [];
    const driver = await open({
      effects: {
        due: (_state, batchId) => (batchId === 'b1' ? [{ batchId, effect: 'first' }] : []),
        target: {
          find: async () => undefined,
          apply: async (effect) => {
            const event = eventBuilders['effect.applied']({ key: effect, result: null });
            assert.equal(log.issue({ kind: 'record', event }, now).kind, 'accepted');
            return null;
          },
        },
      },
      report: (notice) => notices.push(notice),
    });
    await driver.applyEffects();
    assert.deepStrictEqual(
      notices.map((notice) => notice.kind),
      ['effect_failed'],
    );
    const [failed] = notices;
    assert.match(
      failed?.kind === 'effect_failed' ? String(failed.error) : '',
      /The ledger refused \["b1","first"\]/,
    );
  });

  it('gives up an effect past its deadline and applies it in a later pass (regression test)', async () => {
    const signals: (AbortSignal | undefined)[] = [];
    const driver = await open({
      effects: {
        due: (_state, batchId) => (batchId === 'b1' ? [{ batchId, effect: 'first' }] : []),
        target: {
          find: async () => undefined,
          // The first call answers only once it is aborted; the next one at once.
          apply: (_effect, signal) => {
            signals.push(signal);
            if (signals.length > 1) return Promise.resolve(null);
            return new Promise((_resolve, reject) => {
              signal?.addEventListener('abort', () => reject(signal.reason));
            });
          },
        },
        deadlineMs: 20,
      },
    });
    const effect = { batchId: 'b1', effect: 'first' };
    await driver.applyEffects();
    assert.equal(signals[0]?.aborted, true);
    assert.equal(store.findEffect(effect), undefined);
    await driver.applyEffects();
    assert.equal(signals.length, 2);
    assert.notEqual(store.findEffect(effect), undefined);
  });
});
