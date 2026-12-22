// Where a round with nothing to change stops or goes on, on recipes of other shapes. It stops,
// though a later step has succeeded, for another step than the Gauger's that its check sent back,
// on the default deep-brew recipe, and for a Gauger whose own tree is all a later check goes back
// to, on a fake one. It goes on after a rewind into a parallel group that follows the Cellarman's
// step, and after two rewinds by the success the earlier one did not run again from before, on a
// fake one. A recipe choice after a rewind leaves the success before it uncounted. Played through
// `decide`.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import {
  failedBrewerAttempt,
  failedCheckAttempt,
  foundFindingsAttempt,
  roundRef,
  scheduledAttempt,
  startedAttempt,
  stuckOnFindings,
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

/** A recipe whose Tasters run in a group after the Cellarman's step and its check. */
const grouped = fakeRecipes({
  grouped: fakeRecipe({
    steps: ['gauge', 'red', 'implement', 'green', 'tasting'],
    groups: { tasting: ['design', 'safety'] },
    checks: ['red', 'green'],
    proven: 'gauge',
    routes: {
      red: { failed: 'gauge' },
      green: { failed: 'implement' },
      design: { findings: 'gauge' },
    },
  }),
});

describe('a Gauger round its red proof sent back after an earlier and a later rewind', () => {
  /**
   * The lane after the third Gauger round ends with nothing to change: the batch was rewound to the
   * Cellarman's step, which then ran as `again`, and later rewound to a step of the tasting. No
   * attempt starts between the Cellarman's first success and the earlier rewind, so that success is
   * the last one the rewind ran again from before.
   */
  const laneAfterTwoRewinds = (again: readonly Event[]) =>
    laneAfter(
      [
        ordered,
        recipeChosenBy.label({ batchId: 'b1', recipe: 'grouped', reason: 'a test' }),
        scheduledAttempt('gauge', 1),
        startedAttempt('gauge', 1, BASE),
        succeededAttempt('gauge', 1, CODE),
        scheduledAttempt('red', 1),
        startedAttempt('red', 1, CODE),
        succeededAttempt('red', 1, undefined, true),
        scheduledAttempt('implement', 1),
        startedAttempt('implement', 1, CODE),
        succeededAttempt('implement', 1, CODE),
        scheduledAttempt('green', 1),
        eventBuilders['batch.rewound']({ batchId: 'b1', toStepId: 'implement' }),
        scheduledAttempt('implement', 2),
        startedAttempt('implement', 2, CODE),
        ...again,
        eventBuilders['batch.rewound']({ batchId: 'b1', toStepId: 'design' }),
        scheduledAttempt('design', 1),
        startedAttempt('design', 1, CODE),
        foundFindingsAttempt('design', 1),
        scheduledAttempt('gauge', 2, { from: 'design', why: 'findings' }),
        startedAttempt('gauge', 2, CODE),
        succeededAttempt('gauge', 2, CODE),
        scheduledAttempt('red', 2),
        startedAttempt('red', 2, CODE),
        failedCheckAttempt('red', 2),
        scheduledAttempt('gauge', 3, { from: 'red', why: 'failed' }),
        startedAttempt('gauge', 3, CODE),
      ],
      'gauge',
      3,
      grouped,
    );

  it('does not count a Cellarman success from before an earlier rewind after a later rewind', () => {
    assert.equal(laneAfterTwoRewinds([failedBrewerAttempt('implement', 2)]), 'stuck');
  });

  it('counts a Cellarman success between the two rewinds', () => {
    assert.equal(laneAfterTwoRewinds([succeededAttempt('implement', 2, CODE)]), 'brewing');
  });
});

describe('a Gauger round its red proof sent back after a rewind and a later recipe choice', () => {
  it('does not count a Cellarman success from between the rewind and the recipe choice', () => {
    const history: Event[] = [
      ordered,
      recipeChosenBy.label({ batchId: 'b1', recipe: 'grouped', reason: 'a test' }),
      scheduledAttempt('gauge', 1),
      startedAttempt('gauge', 1, BASE),
      succeededAttempt('gauge', 1, CODE),
      scheduledAttempt('red', 1),
      startedAttempt('red', 1, CODE),
      succeededAttempt('red', 1, undefined, true),
      scheduledAttempt('implement', 1),
      startedAttempt('implement', 1, CODE),
      succeededAttempt('implement', 1, CODE),
      eventBuilders['batch.rewound']({ batchId: 'b1', toStepId: 'implement' }),
      scheduledAttempt('implement', 2),
      startedAttempt('implement', 2, CODE),
      succeededAttempt('implement', 2, CODE),
      recipeChosenBy.human({ batchId: 'b1', recipe: 'grouped', reason: 'run it again' }),
      scheduledAttempt('gauge', 2),
      startedAttempt('gauge', 2, CODE),
      succeededAttempt('gauge', 2, CODE),
      scheduledAttempt('red', 2),
      startedAttempt('red', 2, CODE),
      failedCheckAttempt('red', 2),
      scheduledAttempt('gauge', 3, { from: 'red', why: 'failed' }),
      startedAttempt('gauge', 3, CODE),
    ];
    assert.equal(laneAfter(history, 'gauge', 3, grouped), 'stuck');
  });
});

describe('a Gauger round its red proof sent back after a rewind to a child of a parallel group', () => {
  it('goes on when the group follows the Cellarman’s step, which succeeded before the rewind', () => {
    const history: Event[] = [
      ordered,
      recipeChosenBy.label({ batchId: 'b1', recipe: 'grouped', reason: 'a test' }),
      scheduledAttempt('gauge', 1),
      startedAttempt('gauge', 1, BASE),
      succeededAttempt('gauge', 1, CODE),
      scheduledAttempt('red', 1),
      startedAttempt('red', 1, CODE),
      succeededAttempt('red', 1, undefined, true),
      scheduledAttempt('implement', 1),
      startedAttempt('implement', 1, CODE),
      succeededAttempt('implement', 1, CODE),
      scheduledAttempt('green', 1),
      startedAttempt('green', 1, CODE),
      succeededAttempt('green', 1, undefined, true),
      scheduledAttempt('design', 1),
      startedAttempt('design', 1, CODE),
      foundFindingsAttempt('design', 1),
      stuckOnFindings('design', []),
      eventBuilders['batch.rewound']({ batchId: 'b1', toStepId: 'design' }),
      scheduledAttempt('design', 2),
      startedAttempt('design', 2, CODE),
      foundFindingsAttempt('design', 2),
      scheduledAttempt('gauge', 2, { from: 'design', why: 'findings' }),
      startedAttempt('gauge', 2, CODE),
      succeededAttempt('gauge', 2, CODE),
      scheduledAttempt('red', 2),
      startedAttempt('red', 2, CODE),
      failedCheckAttempt('red', 2),
      scheduledAttempt('gauge', 3, { from: 'red', why: 'failed' }),
      startedAttempt('gauge', 3, CODE),
    ];
    assert.equal(laneAfter(history, 'gauge', 3, grouped), 'brewing');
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
