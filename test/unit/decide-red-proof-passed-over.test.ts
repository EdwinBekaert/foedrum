// Where a round with nothing to change still stops though a later step has succeeded: another step
// than the Gauger's that its check sent back, on the default deep-brew recipe, and a Gauger whose
// own tree is all a later check goes back to, on a fake one. Played through `decide`.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import {
  failedCheckAttempt,
  roundRef,
  scheduledAttempt,
  startedAttempt,
  succeededAttempt,
} from '../helpers/commit-round-events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';

const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
const context: Context = {
  now: new Date('2026-10-15T12:00:00.000Z'),
  reminderMs: 48 * 3_600_000,
  routingMs: 3_600_000,
  recipes: loaded.recipes,
};

const BASE = 'a'.repeat(40);
const CODE = 'd'.repeat(40);

const ordered = eventBuilders['batch.ordered']({
  batchId: 'b1',
  order: { issue: 100 },
  routeBy: '2026-12-31T00:00:00.000Z',
});

/** The lane after attempt `attempt` of `stepId` ends with nothing to change, after `history`. */
const laneAfter = (
  history: readonly Event[],
  stepId: string,
  attempt: number,
  recipes = context.recipes,
) => {
  const command: Command = {
    kind: 'finish',
    ...roundRef(stepId, attempt),
    ending: { kind: 'blocked', blockerKind: 'unchanged', summary: 'Nothing to change' },
  };
  const decision = decide(fold([...history]), command, { ...context, recipes });
  assert.ok(decision.kind === 'accepted', JSON.stringify(decision));
  return fold([...history, ...(decision.events as Event[])]).batches.get('b1')?.lane.kind;
};

describe('a Gauger round its red proof sent back, when a later check goes back to the Gauger', () => {
  it('stops for a person, since the Gauger’s own success is no built code', () => {
    const recipes = fakeRecipes({
      own: fakeRecipe({
        steps: ['gauge', 'red', 'again'],
        checks: ['red', 'again'],
        proven: 'gauge',
        routes: { red: { failed: 'gauge' }, again: { failed: 'gauge' } },
      }),
    });
    const history: Event[] = [
      ordered,
      recipeChosenBy.label({ batchId: 'b1', recipe: 'own', reason: 'a test' }),
      scheduledAttempt('gauge', 1),
      startedAttempt('gauge', 1, BASE),
      succeededAttempt('gauge', 1, CODE),
      scheduledAttempt('red', 1),
      startedAttempt('red', 1, CODE),
      failedCheckAttempt('red', 1),
      scheduledAttempt('gauge', 2, { from: 'red', why: 'failed' }),
      startedAttempt('gauge', 2, CODE),
    ];
    assert.equal(laneAfter(history, 'gauge', 2, recipes), 'stuck');
  });
});

describe('a survey round its check sent back, with nothing to change', () => {
  it('stops for a person, though the Cellarman’s step has succeeded', () => {
    const history: Event[] = [
      ordered,
      recipeChosenBy.label({ batchId: 'b1', recipe: 'deep-brew', reason: 'a shared path' }),
      scheduledAttempt('implement', 1),
      startedAttempt('implement', 1, BASE),
      succeededAttempt('implement', 1, CODE),
      scheduledAttempt('survey', 1),
      startedAttempt('survey', 1, CODE),
      succeededAttempt('survey', 1, CODE),
      scheduledAttempt('survey-check', 1),
      startedAttempt('survey-check', 1, CODE),
      failedCheckAttempt('survey-check', 1),
      scheduledAttempt('survey', 2, { from: 'survey-check', why: 'failed' }),
      startedAttempt('survey', 2, CODE),
    ];
    assert.equal(laneAfter(history, 'survey', 2), 'stuck');
  });
});
