// How often a brew's driver looks at serve's lock when checks of merged trees ask whether it starts
// them (#1753): once for a tick, however many ask, and at each ask outside a tick. An in-memory
// store and a runner that never ends an attempt, as driver.test.ts has.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { mergedTreeRef } from '../../src/engine/check-slots.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { type Driver, openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';

const t0 = new Date('2026-10-15T12:00:00.000Z');
const recipes = fakeRecipes({ half: fakeRecipe({ steps: ['plan'] }) });
const hanging: BrewerRunner = {
  start: () => ({ ended: new Promise(() => {}), stop: () => {} }),
  progress: () => undefined,
};

describe("a brew's driver looks at serve's lock", () => {
  let store: EventStore;
  let driver: Driver | undefined;
  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    driver = undefined;
  });
  afterEach(() => {
    driver?.close();
    store.close();
  });

  const log = () => createCommandLog({ store, recipes });
  const order = (batchId: string, issue: number): void => {
    log().issue({ kind: 'order', batchId, order: { issue } }, t0);
    log().issue({ kind: 'route', batchId, recipe: 'half', reason: 'label', source: 'label' }, t0);
  };

  /**
   * A driver of a session, whose looks at serve's lock answer `answers` in turn and are counted, and
   * whose `takes` asks `ask` of each batch a tick takes.
   */
  const opened = async (answers: boolean[], ask: (batchId: string) => void) => {
    const looks: boolean[] = [];
    driver = await openDriver({
      store,
      runner: hanging,
      recipes,
      clock: () => t0,
      lock: () => fakeLock('session-7'),
      takes: (batchId) => {
        ask(batchId);
        return true;
      },
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      serveRuns: () => {
        looks.push(answers[looks.length] ?? false);
        return looks.at(-1) ?? false;
      },
    });
    return { driver, looks };
  };

  it('looks once for a tick, whatever number of merged-tree checks ask, and again for the next tick', async () => {
    const asked: string[] = [];
    const answers: boolean[] = [];
    const { driver: brew, looks } = await opened([true, false], (batchId) => {
      asked.push(batchId);
      answers.push(brew.starts(mergedTreeRef('m1')), brew.starts(mergedTreeRef('m2')));
    });
    order('b1', 1);
    await brew.tick();
    assert.deepStrictEqual(asked, ['b1']);
    assert.deepStrictEqual(looks, [true]);
    order('b2', 2);
    await brew.tick();
    assert.deepStrictEqual(asked, ['b1', 'b2']);
    assert.deepStrictEqual(looks, [true, false]);
    assert.deepStrictEqual(answers, [true, true, false, false]);
  });

  it('looks at each ask outside a tick', async () => {
    const { driver: brew, looks } = await opened([true, false], () => {});
    assert.equal(brew.starts(mergedTreeRef('m1')), true);
    assert.equal(brew.starts(mergedTreeRef('m1')), false);
    assert.deepStrictEqual(looks, [true, false]);
  });
});
