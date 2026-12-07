// The step after a Gauger round that committed nothing: the step a red proof proves is
// the Gauger's, and its red proof runs after every round of it, since the proof expects a failure
// and an earlier success of it says nothing of the tree. Played through `decide` on the default
// deep-brew recipe.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import {
  roundRef,
  scheduledAttempt,
  startedAttempt,
  succeededAttempt,
} from '../helpers/commit-round-events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
const context: Context = {
  now: new Date('2026-10-15T12:00:00.000Z'),
  reminderMs: 48 * 3_600_000,
  routingMs: 3_600_000,
  recipes: loaded.recipes,
};

const BASE = 'a'.repeat(40);
const FIRST = 'c'.repeat(40);

const head: Event[] = [
  eventBuilders['batch.ordered']({
    batchId: 'b1',
    order: { issue: 100 },
    routeBy: '2026-12-31T00:00:00.000Z',
  }),
  recipeChosenBy.label({ batchId: 'b1', recipe: 'deep-brew', reason: 'a shared path' }),
];

/** The Gauger's first attempt, which committed FIRST, and the red proof that passed on it. */
const gauged: Event[] = [
  scheduledAttempt('gauge', 1),
  startedAttempt('gauge', 1, BASE),
  succeededAttempt('gauge', 1, FIRST),
  scheduledAttempt('red', 1),
  startedAttempt('red', 1, FIRST),
  succeededAttempt('red', 1, undefined, true),
];

/** The attempts scheduled by the success of the Gauger's second attempt, which committed nothing. */
const afterGaugeAgain = (events: Event[]): string[] => {
  const command: Command = {
    kind: 'finish',
    ...roundRef('gauge', 2),
    ending: { kind: 'succeeded', output: null },
    tip: FIRST,
  };
  const decision = decide(fold([...head, ...gauged, ...events]), command, context);
  assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  return decision.kind === 'accepted'
    ? decision.events.flatMap((event) =>
        event.type === 'step.scheduled' ? [`${event.stepId}#${event.attempt}`] : [],
      )
    : [];
};

describe('the step after a Gauger round that committed nothing (ADR 0514)', () => {
  it('runs the red proof again, though it passed on the same commit', () => {
    assert.deepStrictEqual(
      afterGaugeAgain([scheduledAttempt('gauge', 2), startedAttempt('gauge', 2, FIRST)]),
      ['red#2'],
    );
  });

  it('runs the red proof, not the step that sent the round back, when a findings round committed nothing', () => {
    assert.deepStrictEqual(
      afterGaugeAgain([
        scheduledAttempt('gauge', 2, { from: 'implement', why: 'findings' }),
        startedAttempt('gauge', 2, FIRST),
      ]),
      ['red#2'],
    );
  });
});
