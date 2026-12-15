// The step after a code round that committed nothing, when a Gauger's round came between it and the
// Taster whose findings sent it: the Cellarman's worktree starts at the commit
// the Gauger made, so a tip equal to its start is not the tree the Taster read. Played through
// `decide` on the default pint recipe.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import {
  foundFindingsAttempt,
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
const GAUGER = 'e'.repeat(40);

const head: Event[] = [
  eventBuilders['batch.ordered']({
    batchId: 'b1',
    order: { issue: 100 },
    routeBy: '2026-12-31T00:00:00.000Z',
  }),
  recipeChosenBy.label({ batchId: 'b1', recipe: 'pint', reason: 'a small change' }),
];

/** The Cellarman, the Finer and green, then the four Tasters of which only acceptance found something. */
const tasted: Event[] = [
  scheduledAttempt('implement', 1),
  startedAttempt('implement', 1, BASE),
  succeededAttempt('implement', 1, FIRST),
  scheduledAttempt('fine', 1),
  startedAttempt('fine', 1, FIRST),
  succeededAttempt('fine', 1, FIRST),
  scheduledAttempt('green', 1),
  startedAttempt('green', 1, FIRST),
  succeededAttempt('green', 1, undefined, true),
  ...['correctness', 'acceptance', 'security', 'design-conformance'].flatMap((id) => [
    scheduledAttempt(id, 1),
    startedAttempt(id, 1, FIRST),
    id === 'acceptance' ? foundFindingsAttempt(id, 1) : succeededAttempt(id, 1),
  ]),
];

const route = { from: 'acceptance', why: 'findings' } as const;

/** The attempts scheduled by the Cellarman's success on `tip`, in its round that started at `start`. */
const afterImplement = (rounds: Event[], start: string, tip: string): string[] => {
  const command: Command = {
    kind: 'finish',
    ...roundRef('implement', 2),
    ending: { kind: 'succeeded', output: null },
    tip,
  };
  const decision = decide(
    fold([
      ...head,
      ...tasted,
      ...rounds,
      scheduledAttempt('implement', 2, route),
      startedAttempt('implement', 2, start),
    ]),
    command,
    context,
  );
  assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  return decision.kind === 'accepted'
    ? decision.events.flatMap((event) =>
        event.type === 'step.scheduled' ? [`${event.stepId}#${event.attempt}`] : [],
      )
    : [];
};

/** The Gauger's round that answered the same findings and committed GAUGER. */
const gaugerRound: Event[] = [
  scheduledAttempt('gauge', 1, route),
  startedAttempt('gauge', 1, FIRST),
  succeededAttempt('gauge', 1, GAUGER),
];

describe('the step after a code round that committed nothing, handed on from the Gauger (ADR 0506)', () => {
  it('runs the Finer, not the Tasters, when the Gauger committed in between', () => {
    assert.deepStrictEqual(afterImplement(gaugerRound, GAUGER, GAUGER), ['fine#2']);
  });

  it('goes straight back to the Tasters when no round came between (regression test)', () => {
    assert.deepStrictEqual(afterImplement([], FIRST, FIRST), ['correctness#2', 'acceptance#2']);
  });

  it('goes straight back to the Tasters when the Gauger committed nothing (regression test)', () => {
    const idle: Event[] = [
      scheduledAttempt('gauge', 1, route),
      startedAttempt('gauge', 1, FIRST),
      succeededAttempt('gauge', 1, FIRST),
    ];
    assert.deepStrictEqual(afterImplement(idle, FIRST, FIRST), ['correctness#2', 'acceptance#2']);
  });
});
