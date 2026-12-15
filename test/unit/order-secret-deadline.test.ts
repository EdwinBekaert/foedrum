// The gate before an attempt of a claimed order runs the sanitizer and edits GitHub while the drive
// waits for it, so the driver renews its leases while the gate runs and aborts the gate when it
// cannot (ADR 0044, ADR 1729). An in-memory store, a runner that starts nothing and a fake gate.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { AttemptRef } from '../../src/engine/attempt-key.ts';
import type { BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import { type Driver, openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import type { OrderSecretGate } from '../../src/engine/order-secrets.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';

const t0 = new Date('2026-11-10T12:00:00.000Z');
const recipes = fakeRecipes({ pint: fakeRecipe({ steps: ['plan', 'implement'] }) });

describe('the time the drive waits for the gate of a claimed order', () => {
  let store: EventStore;
  let log: CommandLog;
  let driver: Driver | undefined;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
    const order = {
      kind: 'order',
      batchId: 'app-7',
      order: { issue: 7, repo: 'acme/app' },
    } as const;
    assert.equal(log.issue(order, t0).kind, 'accepted');
    const route = {
      kind: 'route',
      batchId: 'app-7',
      recipe: 'pint',
      reason: 'label',
      source: 'label',
    } as const;
    assert.equal(log.issue(route, t0).kind, 'accepted');
  });
  afterEach(() => {
    driver?.close();
    store.close();
  });

  const idle: BrewerRunner = {
    start: () => ({ ended: new Promise(() => {}), stop: () => {} }),
    progress: () => undefined,
  };

  // A lease of 20 ms renews every 10 ms, an effect's deadline, while a gate runs.
  const open = async (
    orderSecrets: OrderSecretGate,
    options: { store?: EventStore; clock?: () => Date; runner?: BrewerRunner } = {},
  ): Promise<Driver> =>
    openDriver({
      store: options.store ?? store,
      runner: options.runner ?? idle,
      recipes,
      clock: options.clock ?? (() => t0),
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      orderSecrets,
      leaseMs: 20,
    });

  const aborted = (signal: AbortSignal | undefined): Promise<void> =>
    new Promise((resolve) => {
      if (signal === undefined) throw new Error('the gate was given no signal');
      signal.addEventListener('abort', () => resolve(), { once: true });
    });

  it('renews the leases it holds as often as an effect may take while the gate runs, longer than the lease', async () => {
    let now = t0.getTime();
    const renewed: number[] = [];
    const gate: OrderSecretGate = async (batch) => {
      now += 1000;
      for (let tries = 0; tries < 1000 && renewed.length === 0; tries++) {
        const lease = store.batchLeases(new Date(now)).find((each) => each.batchId === batch.id);
        if (lease?.expiresAt.getTime() === now + 20) renewed.push(now);
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
      return { kind: 'clear', checked: [] };
    };
    driver = await open(gate, { clock: () => new Date(now) });
    await driver.tick();
    assert.deepStrictEqual(renewed, [t0.getTime() + 1000]);
  });

  it('aborts the gate when another driver took the batch meanwhile, which leaves no attempt started', async () => {
    const started: AttemptRef[] = [];
    const runner: BrewerRunner = {
      start: ({ ref }) => {
        started.push(ref);
        return { ended: new Promise(() => {}), stop: () => {} };
      },
      progress: () => undefined,
    };
    const reasons: unknown[] = [];
    const gate: OrderSecretGate = async (batch, _checked, signal) => {
      store.withTransaction((tx) => {
        tx.putBatchLease({
          batchId: batch.id,
          owner: 'other',
          expiresAt: new Date(t0.getTime() + 3_600_000),
        });
      });
      await aborted(signal);
      reasons.push(signal?.reason);
      throw new Error('the gate was aborted');
    };
    driver = await open(gate, { runner });
    await driver.tick();
    assert.equal(reasons.length, 1);
    assert.ok(reasons[0] instanceof Error);
    assert.equal(reasons[0].name, 'AbortError');
    assert.deepStrictEqual(started, []);
    assert.deepStrictEqual(driver.held(), []);
  });

  it('aborts the gate with the error when the leases cannot be renewed', async () => {
    const failure = new Error('the store is gone');
    let failing = false;
    const flaky: EventStore = {
      ...store,
      withTransaction: (work) => {
        if (failing) throw failure;
        return store.withTransaction(work);
      },
    };
    const reasons: unknown[] = [];
    const gate: OrderSecretGate = async (_batch, _checked, signal) => {
      failing = true;
      await aborted(signal);
      failing = false;
      reasons.push(signal?.reason);
      throw new Error('the gate was aborted');
    };
    driver = await open(gate, { store: flaky });
    await driver.tick();
    assert.deepStrictEqual(reasons, [failure]);
  });

  it('renews the leases of the batches it holds just before the gate starts, as before every effect', async () => {
    const other = {
      kind: 'order',
      batchId: 'app-8',
      order: { issue: 8, repo: 'acme/app' },
    } as const;
    assert.equal(log.issue(other, t0).kind, 'accepted');
    const route = {
      kind: 'route',
      batchId: 'app-8',
      recipe: 'pint',
      reason: 'label',
      source: 'label',
    } as const;
    assert.equal(log.issue(route, t0).kind, 'accepted');
    const runner: BrewerRunner = {
      start: () => ({ ended: new Promise(() => {}), stop: () => {} }),
      progress: () => undefined,
    };
    // The gate of app-7, which the driver starts first, lets a second pass and fails, so nothing
    // renews the lease of app-7 after it; the gate of app-8 then reads that lease, which the driver
    // renewed last before that gate started.
    let now = t0.getTime();
    const clock = (): Date => new Date(now);
    const leaseMs = 60_000;
    const seen: { expiresAt: Date | undefined; at: number }[] = [];
    const gate: OrderSecretGate = async (batch) => {
      if (batch.id === 'app-7') {
        now += 1000;
        throw new Error('the scan failed');
      }
      if (batch.id === 'app-8') {
        const lease = store.batchLeases(t0).find(({ batchId }) => batchId === 'app-7');
        seen.push({ expiresAt: lease?.expiresAt, at: now });
      }
      return { kind: 'clear', checked: [] };
    };
    driver = await openDriver({
      store,
      runner,
      recipes,
      clock,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      orderSecrets: gate,
      leaseMs,
    });
    await driver.tick();
    assert.equal(seen.length, 1);
    assert.ok(seen[0] !== undefined);
    assert.ok(seen[0].at > t0.getTime());
    assert.equal(seen[0].expiresAt?.getTime(), seen[0].at + leaseMs);
  });
});
