// `foedrum recipe` at the stop of a step that chooses the recipe (#1756): the recipe it sets is
// brewed by a person's choice, so the status comment lists that step first, as it does when the
// person answers its question (ADR 0542). A stop of any other step has no recipe choice to keep.
// Played through `decide`, the fold and `renderStatus`.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import type { Event, StuckReason } from '../../src/schemas/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import { stuckAtEvents } from '../helpers/stuck-events.ts';

const at = '2026-10-15T12:00:00.000Z';
const context: Context = {
  now: new Date(at),
  reminderMs: 48 * hour,
  routingMs: hour,
  recipes: fakeRecipes({
    pint: fakeRecipe({ steps: ['plan', 'implement'] }),
    choose: fakeRecipe({ steps: ['innkeep', 'act'], chooses: ['innkeep'] }),
  }),
};
const asked = {
  q: 'Which recipe brews this?',
  options: ['pint', 'stout'],
  recommended: 'pint',
  whyBlocking: 'the order names none',
};
const options = ['answer', 'recipe', 'cancel'] as const;

/** The status comment of the batch after a person typed `foedrum recipe` for `pint` at `reason`'s stop. */
const afterRecipe = (recipe: string, reason: StuckReason): string => {
  const events: Event[] = stuckAtEvents(recipe, reason, [...options]);
  const decision = decide(
    fold(events),
    {
      kind: 'recipe',
      batchId: '100-1',
      recipe: 'pint',
      reason: 'the person knows better',
      by: 'octocat',
      via: 'terminal',
    },
    context,
  );
  assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  const batch = fold([
    ...events,
    ...(decision.kind === 'accepted' ? decision.events : []),
  ]).batches.get('100-1');
  assert.ok(batch !== undefined);
  return renderStatus(batch, ['plan', 'implement']);
};

/** The place of the line that opens the step `stepId` in `text`, among the lines of its steps. */
const placeOf = (text: string, stepId: string): number =>
  text.split('\n').findIndex((line) => line.startsWith('- ') && line.includes(`\`${stepId}\`:`));

describe('foedrum recipe at the stop of a step that chooses the recipe (#1756)', () => {
  const text = afterRecipe('choose', {
    kind: 'needs_input',
    stepId: 'innkeep',
    questions: [asked],
    choosesRecipe: true,
  });

  it('lists that step first, before the steps of the recipe it chose', () => {
    const innkeep = placeOf(text, 'innkeep');
    const plan = placeOf(text, 'plan');
    assert.ok(innkeep >= 0, text);
    assert.ok(plan >= 0, text);
    assert.ok(innkeep < plan, text);
  });
});

describe('foedrum recipe at the stop of a step that chooses nothing', () => {
  it('lists the steps in the order of the recipe, the stopped step among them: regression test', () => {
    const text = afterRecipe('choose', {
      kind: 'needs_input',
      stepId: 'act',
      questions: [asked],
    });
    const act = placeOf(text, 'act');
    const plan = placeOf(text, 'plan');
    assert.ok(act >= 0, text);
    assert.ok(plan >= 0, text);
    assert.ok(plan < act, text);
  });
});
