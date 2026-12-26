// What `foedrum recipe` asks its recipes with: the batch's repository with every lookup. Through
// runCli with an in-memory event store and fake recipes; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runCli } from '../../src/cli/run.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import { breweryConfig } from '../helpers/brewery-config.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { assertAllAsked, type Lookup, recordedRecipes } from '../helpers/shelf.ts';

const t0 = new Date('2026-10-15T12:00:00.000Z');
const oneRepository = BreweryConfig.parse(
  breweryConfig({ brewery: 'acme/brewery', users: ['ada'] }),
);

describe('foedrum recipe: what it asks its recipes with', () => {
  it('asks for the recipe of a Brewery order with the one repository of its Brewery', async () => {
    const store = openSqliteEventStore(':memory:');
    const recipes = fakeRecipes({ pint: fakeRecipe({ steps: ['plan'] }) });
    const ordered = createCommandLog({ store, recipes }).issue(
      { kind: 'order', batchId: '12-1', order: { issue: 12 } },
      t0,
    );
    assert.equal(ordered.kind, 'accepted');
    const lookups: Lookup[] = [];
    const recorded = recordedRecipes(recipes, lookups);
    const context = storeCliContext(store, recipes, {
      recipes: () => recorded,
      config: () => oneRepository,
    });
    const result = await runCli(['recipe', '12', 'pint', 'it is small'], context);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(lookups.some(({ of, name }) => of === 'turnedOff' && name === 'pint'));
    assert.ok(lookups.some(({ of, name }) => of === 'recipe' && name === 'pint'));
    assertAllAsked(lookups, { repo: 'acme/web' });
    store.close();
  });
});
