// Callers that ask the shelf for one batch of many: rack's archive, serve's refusal of the default
// recipe and the recipe label.

import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { wireDriver } from '../../src/cli/driver-wiring.ts';
import { runServe } from '../../src/cli/serve.ts';
import { serveSetup } from '../../src/cli/serve-config.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { rackActions } from '../../src/engine/rack.ts';
import type { Event } from '../../src/schemas/events.ts';
import { repositoryConfig } from '../helpers/brewery-config.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { behave, fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { clone, config, local, serveInputs } from '../helpers/serve-brewery.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';
import { assertAllAsked, type Lookup, recordedRecipes } from '../helpers/shelf.ts';

describe("the shelf: rack's archive", () => {
  it('asks for the recipe of each batch it may archive with the one repository of its Brewery', async () => {
    const lookups: Lookup[] = [];
    const recipes = recordedRecipes(
      fakeRecipes({
        rack: fakeRecipe({
          steps: ['archive'],
          actions: { archive: 'archive' },
          pullRequests: [],
        }),
      }),
      lookups,
    );
    const applied = (effect: string): Event =>
      eventBuilders['effect.applied']({ key: effectKey.encode({ batchId: '6-1', effect }) });
    const state = fold([
      eventBuilders['batch.ordered']({ batchId: '6-1', order: { issue: 6 } }),
      recipeChosenBy.label({ batchId: '6-1', recipe: 'rack' }),
      eventBuilders['batch.on_tap']({ batchId: '6-1', pullRequests: [] }),
      applied('close.comment'),
      applied('close.issue'),
      eventBuilders['batch.ordered']({ batchId: '20-1', order: { issue: 20 } }),
      recipeChosenBy.label({ batchId: '20-1', recipe: 'rack' }),
      eventBuilders['step.scheduled']({ batchId: '20-1', stepId: 'archive' }),
    ]);
    const forgotten: string[] = [];
    const actions = rackActions({
      brewery: 'acme/brewery',
      recipes,
      repositories: [{ repo: 'acme/web' }],
      state: () => state,
      store: { forget: (batchIds) => void forgotten.push(...batchIds) },
      shelf: { shelve: async () => {}, dates: async () => [], drop: async () => {} },
      proof: { drop: async () => {} },
      issueState: async () => 'closed',
      temporary: join('nowhere', '.foedrum', 'tmp'),
      clock: () => new Date('2027-12-24T12:00:00.000Z'),
    });
    const [key] = actions.due(state, { batchId: '20-1', stepId: 'archive', attempt: 1 });
    assert.ok(key);
    await actions.target.apply(effectKey.encode(key));
    assert.deepStrictEqual(forgotten, ['6-1']);
    assertAllAsked(lookups, { repo: 'acme/web' });
  });
});

describe('the shelf: the callers serve wires', () => {
  const f = serveFixture();

  it('asks whether the default recipe can brew a claimed order with the repository of that order', async () => {
    const result = serveSetup(
      serveInputs({
        files: {
          ...serveInputs().files,
          config: config({
            repositories: {
              'acme/web': repositoryConfig({ tools: [] }),
              'acme/api': repositoryConfig({ tools: [] }),
            },
          }),
          local: local({
            workRoot: f.dir.path,
            clones: { 'acme/web': clone, 'acme/api': resolve('src', 'api') },
          }),
        },
      }),
    );
    const setup = result.kind === 'ready' ? result.setup : assert.fail(JSON.stringify(result));
    const lookups: Lookup[] = [];
    f.setup = { ...setup, recipes: recordedRecipes(setup.recipes, lookups) };
    f.store = { ...f.store, forget: () => {} };
    const log = createCommandLog({ store: f.store, recipes: setup.recipes });
    // Two claimed batches, each with the Brewery issue the driver opened as its order, unlabelled.
    for (const [batchId, repo, opened] of [
      ['web-7', 'acme/web', 20],
      ['api-8', 'acme/api', 21],
    ] as const) {
      log.issue({ kind: 'order', batchId, order: { issue: 7, repo } }, t0);
      const key = effectKey.encode({ batchId, effect: 'order.issue' });
      const event = eventBuilders['effect.applied']({ key, result: opened });
      log.issue({ kind: 'record', event }, t0);
    }
    const github = fakeGitHubApi({
      login: 'ann',
      issues: {
        'acme/brewery': [20, 21].map((number) => ({
          number,
          labels: [],
          author: 'ann',
          body: 'Add it.',
        })),
      },
    });
    const refused = () => f.lines.filter((line) => line.includes('to brew it with by default'));
    let waits = 0;
    const ran = await runServe(
      f.setup,
      f.shell({
        fetch: github.fetch,
        wait: async () => {
          await new Promise((done) => setTimeout(done, 1));
          if (refused().length === 2 || ++waits > 200) f.controller.abort();
        },
      }),
    );
    assert.equal(ran, 0);
    assert.equal(refused().length, 2, f.lines.join('\n'));
    const asked = lookups
      .filter(({ of, name }) => of === 'recipe' && name === setup.defaultRecipe)
      .map((lookup) => lookup.asked?.repo);
    assert.deepStrictEqual([...new Set(asked)].sort(), ['acme/api', 'acme/web']);
  });

  it('asks whether a chosen recipe is one to label with the one repository of its Brewery', async () => {
    const lookups: Lookup[] = [];
    const setup = { ...f.setup, recipes: recordedRecipes(f.setup.recipes, lookups) };
    const log = createCommandLog({ store: f.store, recipes: f.setup.recipes });
    log.issue({ kind: 'order', batchId: '13-1', order: { issue: 13 } }, t0);
    f.store.withTransaction((tx) =>
      tx.append(
        recipeChosenBy.human({
          batchId: '13-1',
          recipe: 'stout',
          reason: 'the answer',
          by: 'ann',
          via: 'terminal',
        }),
      ),
    );
    const { driver } = await wireDriver(
      setup,
      f.shell({
        runner: () =>
          fakeBrewerRunner(() => behave.hang({ lastProgressAt: t0, turnsWithoutProgress: 0 })),
      }),
      { lock: f.lock },
      { takes: () => true, say: () => {}, report: () => {}, live: () => setup },
    );
    await driver.tick();
    assert.ok(f.store.findEffect({ batchId: '13-1', effect: 'recipe-label:stout' }));
    assertAllAsked(lookups, { repo: 'acme/web' });
  });
});
