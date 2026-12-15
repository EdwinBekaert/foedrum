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
});
