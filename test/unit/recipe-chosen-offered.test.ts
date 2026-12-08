// Every batch.recipe_chosen records `offered`, the names of the recipes the Brewery had when the
// recipe was chosen (ADR 0908c): by a label's route, the router's, the foedrum recipe command and the
// answer to the Innkeeper's question, each from the recipes decide is given. Through decide, the
// command log, `foedrum recipe` and the loaded recipes; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runCli } from '../../src/cli/run.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const at = '2026-10-15T12:00:00.000Z';
const now = new Date(at);
const by = { by: 'octocat', via: 'comment' } as const;

const recipes = fakeRecipes({
  nip: fakeRecipe({ steps: ['patch'] }),
  'deep-brew': fakeRecipe({ steps: ['plan', 'implement'] }),
  mash: fakeRecipe({ type: 'mash', steps: ['plan'], pullRequests: [] }),
  // Its one step's answer chooses the recipe.
  'mash-in': fakeRecipe({ steps: ['innkeep'], chooses: ['innkeep'], pullRequests: [] }),
});
const names = ['deep-brew', 'mash', 'mash-in', 'nip'];
// Another Brewery, which has fewer recipes.
const smaller = fakeRecipes({
  nip: fakeRecipe({ steps: ['patch'] }),
  stout: fakeRecipe({ steps: ['analyze'] }),
});
const smallerNames = ['nip', 'stout'];

const within = (brewery: Context['recipes'] = recipes): Context => ({
  now,
  reminderMs: 48 * hour,
  routingMs: hour,
  recipes: brewery,
});
const ordered = eventBuilders['batch.ordered']({
  batchId: 'b1',
  order: { issue: 100 },
  routeBy: '2026-12-31T00:00:00.000Z',
});
const which = {
  q: 'Which recipe brews #100? Suggested: deep-brew: it touches three areas',
  options: ['nip', 'deep-brew'],
  recommended: 'deep-brew',
  whyBlocking: 'The recipe decides what runs next',
};
/** Batch b1 Stuck at the Innkeeper's question, which its recipe mash-in asks. */
const asking: Event[] = [
  ordered,
  recipeChosenBy.label({ batchId: 'b1', recipe: 'mash-in', reason: 'label' }),
  eventBuilders['step.scheduled']({ batchId: 'b1', stepId: 'innkeep', attempt: 1, deadlineAt: at }),
  eventBuilders['step.started']({ batchId: 'b1', stepId: 'innkeep', attempt: 1, at }),
  eventBuilders['batch.stuck']({
    batchId: 'b1',
    reason: { kind: 'needs_input', stepId: 'innkeep', questions: [which] },
    options: ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'],
    remindAt: '2026-10-17T12:00:00.000Z',
    at,
  }),
];

const route = (
  source: 'label' | 'router',
  recipe = 'nip',
): Extract<Command, { kind: 'route' }> => ({
  kind: 'route',
  batchId: 'b1',
  recipe,
  reason: `the ${source} chose ${recipe}`,
  source,
});
const recipeCommand = (recipe: string): Command => ({
  kind: 'recipe',
  batchId: 'b1',
  recipe,
  reason: 'a person knows better',
  ...by,
});
const answerCommand = (recipe: string): Command => ({
  kind: 'answer',
  batchId: 'b1',
  ...by,
  answers: [{ q: which.q, answer: recipe }],
});

const decided = (events: Event[], command: Command, context = within()): readonly Event[] => {
  const decision = decide(fold(events), command, context);
  assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  return decision.kind === 'accepted' ? decision.events : [];
};
/** The recipe choice among `events`, which they must hold. */
const choiceOf = (events: readonly Event[]) => {
  const found = events.find(
    (event): event is Extract<Event, { type: 'batch.recipe_chosen' }> =>
      event.type === 'batch.recipe_chosen',
  );
  assert.ok(found !== undefined, 'no batch.recipe_chosen');
  return found;
};
/** What the choice holds beyond its type's fields as the schema has them, in one order. */
const offeredOf = (events: readonly Event[]): unknown => {
  const choice = choiceOf(events);
  const offered: unknown = 'offered' in choice ? choice.offered : undefined;
  return Array.isArray(offered) ? [...offered].sort() : offered;
};
/** The fields of the choice that `offered` joins, which stay as they were. */
const withoutOffered = (chosen: object) =>
  Object.fromEntries(Object.entries(chosen).filter(([key]) => key !== 'offered'));
const keptOf = (events: readonly Event[]) => withoutOffered(choiceOf(events));

describe('decide route: a label’s and the router’s choice record the recipes offered (ADR 0908c)', () => {
  for (const source of ['label', 'router'] as const) {
    it(`records the names of the recipes the Brewery has on a route by the ${source}`, () => {
      assert.deepEqual(offeredOf(decided([ordered], route(source))), names);
    });
  }

  it('records the recipes it did not choose as well as the one it did', () => {
    const offered = offeredOf(decided([ordered], route('label', 'deep-brew')));
    assert.deepEqual(offered, names);
  });

  it('records the recipes of the Brewery at the choice, not those of another', () => {
    const events = decided([ordered], route('label'), within(smaller));
    assert.deepEqual(offeredOf(events), smallerNames);
  });

  it('records the recipes of a Brewery loaded from its recipe files', () => {
    const loaded = loadRecipes({
      recipes: ['pale', 'mild'].map((name) => ({
        path: `recipes/${name}.jsonc`,
        text: recipeText(name, [brewerStep('plan', 'malt')], { testFirst: false }),
      })),
      brewers: [{ path: 'brewers/malt.md', text: brewerText('malt') }],
    });
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    assert.deepEqual([...loaded.recipes.names()].sort(), ['mild', 'pale']);
    assert.deepEqual(
      offeredOf(decided([ordered], route('label', 'pale'), within(loaded.recipes))),
      ['mild', 'pale'],
    );
  });

  it('keeps the recipe, its type, the reason and the source of a label’s route: regression test', () => {
    const expected = recipeChosenBy.label({
      batchId: 'b1',
      recipe: 'mash',
      recipeType: 'mash',
      reason: 'the label chose mash',
    });
    assert.deepEqual(keptOf(decided([ordered], route('label', 'mash'))), withoutOffered(expected));
  });

  it('still refuses a route to a recipe the Brewery does not have: regression test', () => {
    const decision = decide(fold([ordered]), route('label', 'porter'), within());
    assert.equal(decision.kind, 'refused', JSON.stringify(decision));
    assert.ok(
      decision.kind === 'refused' && /the Brewery has no recipe porter/.test(decision.reason),
      JSON.stringify(decision),
    );
  });
});

describe('decide recipe: the foedrum recipe command records the recipes offered (ADR 0908c)', () => {
  it('records the names of the recipes the Brewery has when a person chooses for an ordered batch', () => {
    assert.deepEqual(offeredOf(decided([ordered], recipeCommand('deep-brew'))), names);
  });

  it('records them when a person chooses again for a Stuck batch', () => {
    assert.deepEqual(offeredOf(decided(asking, recipeCommand('nip'))), names);
  });

  it('records the recipes of the Brewery at the choice, not those of another', () => {
    const events = decided([ordered], recipeCommand('stout'), within(smaller));
    assert.deepEqual(offeredOf(events), smallerNames);
  });

  it('keeps who chose, from where, and the recipe with its type: regression test', () => {
    const expected = recipeChosenBy.human({
      batchId: 'b1',
      recipe: 'mash',
      recipeType: 'mash',
      reason: 'a person knows better',
      ...by,
    });
    assert.deepEqual(keptOf(decided([ordered], recipeCommand('mash'))), withoutOffered(expected));
  });
});

describe('decide answer: the answer to the Innkeeper records the recipes offered (ADR 0908c)', () => {
  it('records the names of the recipes the Brewery has, not only the options the question gave', () => {
    // The question offered two of the four recipes; the choice records all the Brewery had.
    assert.deepEqual(offeredOf(decided(asking, answerCommand('nip'))), names);
  });

  it('records the same names whichever option the person answers', () => {
    assert.deepEqual(offeredOf(decided(asking, answerCommand('deep-brew'))), names);
  });

  it('keeps the step that asked and the recipe the question suggested: regression test', () => {
    const expected = recipeChosenBy.human({
      batchId: 'b1',
      recipe: 'nip',
      recipeType: 'brew',
      reason: 'the answer at innkeep: nip, not the suggested deep-brew',
      ...by,
      askedBy: 'innkeep',
      suggested: 'deep-brew',
    });
    assert.deepEqual(keptOf(decided(asking, answerCommand('nip'))), withoutOffered(expected));
  });
});

describe('the recipes offered, stored with the choice (ADR 0908c)', () => {
  it('stores a label’s route through the command log with the names of the recipes', () => {
    const store = openSqliteEventStore(':memory:');
    try {
      const log = createCommandLog({ store, recipes });
      const issue = (command: Command) =>
        assert.equal(log.issue(command, now).kind, 'accepted', JSON.stringify(command));
      issue({ kind: 'order', batchId: '100-1', order: { issue: 100 } });
      issue({ ...route('label'), batchId: '100-1' });
      const stored = store.eventsAfter(0).map(({ event }) => event);
      assert.deepEqual(offeredOf(stored), names);
    } finally {
      store.close();
    }
  });

  it('stores foedrum recipe with the names of the recipes', async () => {
    const store = openSqliteEventStore(':memory:');
    try {
      store.withTransaction((tx) => {
        tx.append(eventBuilders['batch.ordered']({ ...ordered, batchId: '100-1' }));
      });
      const before = store.lastEventId();
      const result = await runCli(
        ['recipe', '100', 'deep-brew', 'a deep change'],
        storeCliContext(store, recipes),
      );
      assert.equal(result.exitCode, 0, result.stderr);
      const events = store.eventsAfter(before).map(({ event }) => event);
      assert.deepEqual(offeredOf(events), names);
    } finally {
      store.close();
    }
  });
});
