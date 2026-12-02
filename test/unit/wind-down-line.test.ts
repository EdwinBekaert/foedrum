// The line a wind-down of the Brewery says (#1239, ADR 0472): how many batches still brew, where
// `foedrum status` and serve's live line say it, and the refusal of a second wind-down.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createLiveLine } from '../../src/cli/live-line.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Command } from '../../src/engine/decide.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { windDownLine } from '../../src/engine/wind-down.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { fakeScreen } from '../helpers/fake-screen.ts';
import { t0 } from '../helpers/serve-fixture.ts';
import { endWindDownCommand, windDownCommand } from '../helpers/wind-down.ts';

const recipes = fakeRecipes({ pint: fakeRecipe({ steps: ['plan', 'implement'], maxAttempts: 2 }) });

describe('windDownLine (#1239)', () => {
  let store: EventStore;
  let log: CommandLog;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
  });
  afterEach(() => store.close());

  const accept = (command: Command) => {
    const decision = log.issue(command, t0);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  /** Orders issue `n` as batch `b<n>`; routed to pint, it brews, left Ordered it does not. */
  const order = (n: number, routed: boolean): void => {
    accept({ kind: 'order', batchId: `b${n}`, order: { issue: n } });
    if (routed) {
      accept({
        kind: 'route',
        batchId: `b${n}`,
        recipe: 'pint',
        reason: 'label',
        source: 'label',
      });
    }
  };
  const tail = ', nothing new starts; serve stops when none brews';

  it('says nothing while the Brewery does not wind down', () => {
    order(12, true);
    assert.equal(windDownLine(log.state()), undefined);
  });

  it('counts the batches that brew, and not one that is Ordered', () => {
    order(12, true);
    order(13, true);
    order(14, false);
    accept(windDownCommand());
    assert.equal(windDownLine(log.state()), `winding down: 2 batches still brewing${tail}`);
  });

  it('says one batch in the singular, and none once no batch brews', () => {
    order(12, true);
    order(13, false);
    accept(windDownCommand());
    assert.equal(windDownLine(log.state()), `winding down: 1 batch still brewing${tail}`);
    const empty = createCommandLog({ store: openSqliteEventStore(':memory:'), recipes });
    assert.equal(empty.issue(windDownCommand(), t0).kind, 'accepted');
    assert.equal(windDownLine(empty.state()), `winding down: 0 batches still brewing${tail}`);
  });

  it('says nothing once the wind-down ended', () => {
    accept(windDownCommand());
    accept(endWindDownCommand());
    assert.equal(windDownLine(log.state()), undefined);
  });

  it('refuses a second wind-down while one is in force, with why, and a new one once it ended', () => {
    accept(windDownCommand());
    const again = log.issue(windDownCommand({ by: 'grace' }), t0);
    assert.equal(again.kind, 'refused');
    assert.match(again.kind === 'refused' ? again.reason : '', /already winding down/);
    accept(endWindDownCommand());
    accept(windDownCommand({ by: 'grace' }));
    assert.equal(log.state().windDown?.by, 'grace');
  });
});

describe('the live line while the Brewery winds down (#1239)', () => {
  const drawn = async (lead: string | undefined): Promise<string[]> => {
    const screen = fakeScreen(200);
    const line = createLiveLine({
      terminal: screen.terminal,
      signal: new AbortController().signal,
      clock: () => t0,
      wait: async () => {},
      batches: () => [],
      lead: () => lead,
    });
    await line.pause(1000);
    return screen.rewrites().map((text) => text.slice(2));
  };

  it('puts what it leads with before waiting for work, when no batch is driven', async () => {
    assert.deepStrictEqual(await drawn('winding down: 0 batches'), [
      'winding down: 0 batches ; waiting for work',
    ]);
  });

  it('says only that it waits for work when it leads with nothing', async () => {
    assert.deepStrictEqual(await drawn(undefined), ['waiting for work']);
  });
});
