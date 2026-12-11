// The answer to a step that chooses the recipe meets the chosen recipe's `concurrency`: the router
// holds a route at a recipe's limit, and a person's answer is held the same way, so five claimed
// issues answered `deep` never brew together past its limit (#1758). Through decide, on a batch Stuck
// at the question of a recipe choice; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import { stuckAtEvents } from '../helpers/stuck-events.ts';

const at = '2026-10-15T12:00:00.000Z';
const asked = {
  q: 'Which recipe brews this?',
  options: ['deep', 'quick'],
  recommended: 'deep',
  whyBlocking: 'the order names none',
};
const choose: Command = {
  kind: 'answer',
  batchId: '100-1',
  by: 'octocat',
  via: 'terminal',
  answers: [{ q: asked.q, answer: 'deep' }],
};

/** The recipes of a Brewery whose `deep` brews at most `limit` batches at once. */
const contextWith = (limit: number | undefined): Context => ({
  now: new Date(at),
  reminderMs: 48 * hour,
  routingMs: hour,
  recipes: fakeRecipes({
    // The batch that asks which recipe brews it.
    choose: fakeRecipe({ steps: ['pick'], chooses: ['pick'] }),
    deep: {
      ...fakeRecipe({ steps: ['plan', 'implement'] }),
      ...(limit === undefined ? {} : { concurrency: limit }),
    },
    quick: fakeRecipe({ steps: ['patch'] }),
  }),
});

/** The batch of issue 100, Stuck at the question of the recipe choice. */
const asking: Event[] = stuckAtEvents('choose', {
  kind: 'needs_input',
  stepId: 'pick',
  questions: [asked],
  choosesRecipe: true,
});

/** A batch of `recipe` whose first step runs: it is Brewing. */
const brewingOf = (batchId: string, recipe: string): Event[] => [
  eventBuilders['batch.ordered']({
    batchId,
    order: { issue: Number.parseInt(batchId, 10) },
    routeBy: at,
  }),
  recipeChosenBy.label({ batchId, recipe, reason: 'label' }),
  eventBuilders['step.scheduled']({ batchId, stepId: 'plan', attempt: 1, deadlineAt: at }),
  eventBuilders['step.started']({ batchId, stepId: 'plan', attempt: 1, at }),
];

const decided = (events: Event[], limit: number | undefined, command: Command = choose) =>
  decide(fold(events), command, contextWith(limit));

describe('the answer that chooses a recipe at its concurrency (#1758)', () => {
  it('refuses the answer while the chosen recipe brews its limit, naming the limit', () => {
    const decision = decided([...asking, ...brewingOf('200-1', 'deep')], 1);
    assert.equal(decision.kind, 'refused', JSON.stringify(decision));
    assert.match(
      decision.kind === 'refused' ? decision.reason : '',
      /recipe deep brews its 1 at once \(concurrency\)/,
    );
  });

  it('counts every batch of the recipe that brews: two of a limit of two refuse the answer', () => {
    const brewing = [...brewingOf('200-1', 'deep'), ...brewingOf('300-1', 'deep')];
    const decision = decided([...asking, ...brewing], 2);
    assert.equal(decision.kind, 'refused', JSON.stringify(decision));
    assert.match(
      decision.kind === 'refused' ? decision.reason : '',
      /recipe deep brews its 2 at once \(concurrency\)/,
    );
  });

  it('chooses the recipe and starts its first step while it brews one less than its limit: regression test', () => {
    const decision = decided([...asking, ...brewingOf('200-1', 'deep')], 2);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    const types = decision.kind === 'accepted' ? decision.events.map(({ type }) => type) : [];
    assert.deepEqual(types, [
      'input.received',
      'batch.recipe_chosen',
      'batch.resumed',
      'step.scheduled',
    ]);
  });

  it('chooses a recipe that has no limit of its own, though another recipe is at its limit: regression test', () => {
    const quick: Command = { ...choose, answers: [{ q: asked.q, answer: 'quick' }] };
    const decision = decided([...asking, ...brewingOf('200-1', 'deep')], 1, quick);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  });

  it('counts no batch of the recipe that is not Brewing: one on tap leaves the place free: regression test', () => {
    const onTap = eventBuilders['batch.on_tap']({ batchId: '200-1', pullRequests: [] });
    const decision = decided([...asking, ...brewingOf('200-1', 'deep'), onTap], 1);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  });
});
