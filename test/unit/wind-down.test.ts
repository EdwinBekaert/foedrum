// wind-down (#1239): a person's wind-down of the Brewery is recorded with who and from where, and
// holds no batch: what brews goes on, and a scheduled attempt keeps its deadline. What the intake,
// the driver and serve do under it is in intake.test.ts, driver.test.ts and serve-wind-down.test.ts.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Command } from '../../src/engine/decide.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import type { Batch } from '../../src/engine/fold.ts';
import { pauseOf } from '../../src/engine/pauses.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { planTick } from '../../src/engine/supervisor.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { windDownCommand, windDownStarted } from '../helpers/wind-down.ts';

const minute = 60_000;
const t0 = new Date('2026-10-26T12:00:00.000Z');
const at = (minutes: number): Date => new Date(t0.getTime() + minutes * minute);
const recipes = fakeRecipes({ pint: fakeRecipe({ steps: ['plan', 'implement'], maxAttempts: 2 }) });

describe('wind-down (#1239)', () => {
  let store: EventStore;
  let log: CommandLog;
  let now: Date;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
    now = t0;
  });
  afterEach(() => store.close());

  const accept = (command: Command) => {
    const decision = log.issue(command, now);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    return decision.kind === 'accepted' ? decision.events : [];
  };
  /** Orders issue `n` of the Brewery as batch `b<n>` and routes it to pint: plan#1 is scheduled. */
  const order = (n: number): string => {
    const batchId = `b${n}`;
    accept({ kind: 'order', batchId, order: { issue: n } });
    accept({ kind: 'route', batchId, recipe: 'pint', reason: 'label', source: 'label' });
    return batchId;
  };
  const batch = (batchId: string): Batch => {
    const found = log.state().batches.get(batchId);
    assert.ok(found, `batch ${batchId}`);
    return found;
  };

  it('records who wound the Brewery down and from where', () => {
    order(12);
    assert.deepStrictEqual(accept(windDownCommand({ by: 'ada', via: 'terminal' })), [
      windDownStarted({ by: 'ada', via: 'terminal' }),
    ]);
  });

  it('holds no batch of the Brewery: a batch that brews is paused by nothing', () => {
    order(12);
    accept(windDownCommand());
    assert.equal(pauseOf(log.state(), batch('b12')), undefined);
    assert.equal(batch('b12').lane.kind, 'brewing');
  });

  it('lets the supervisor expire the scheduled attempt of a batch that brews, as without it', () => {
    order(12);
    accept(windDownCommand());
    now = at(2 * 60);
    const plan = planTick({
      state: log.state(),
      due: store.batchesPastDeadline(now),
      expiredLeases: [],
      progress: { progress: () => undefined },
      recipes,
      now,
    });
    assert.deepStrictEqual(
      plan.commands.map((command) => `${command.kind} ${command.batchId}`),
      ['expire b12'],
    );
  });
});
