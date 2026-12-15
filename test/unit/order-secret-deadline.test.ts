// The gate before an attempt of a claimed order runs the sanitizer and edits GitHub while the drive
// waits for it, so the driver holds it to an effect's deadline, below the lease (ADR 0044, ADR 1729).
// An in-memory store, a runner that starts nothing and a fake gate that waits for its signal.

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

  it('ends when an effect may no longer take, which leaves no attempt started and the next tick scanning again', async () => {
    const started: AttemptRef[] = [];
    const runner: BrewerRunner = {
      start: ({ ref }) => {
        started.push(ref);
        return { ended: new Promise(() => {}), stop: () => {} };
      },
      progress: () => undefined,
    };
    const signals: AbortSignal[] = [];
    const gate: OrderSecretGate = async (_batch, _checked, signal) => {
      if (signal === undefined) throw new Error('the gate was given no signal');
      signals.push(signal);
      await new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
      throw new Error('the gate ended at its deadline');
    };
    // A lease of 2 ms gives an effect a deadline of 1 ms.
    driver = await openDriver({
      store,
      runner,
      recipes,
      clock: () => t0,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      orderSecrets: gate,
      leaseMs: 2,
    });
    await driver.tick();
    assert.equal(signals.length, 1);
    assert.ok(signals[0]?.aborted);
    assert.deepStrictEqual(started, []);
    await driver.tick();
    assert.equal(signals.length, 2);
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
