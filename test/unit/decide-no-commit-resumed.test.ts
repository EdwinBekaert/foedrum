// The step after a Cellarman round that resumed a session and committed nothing: a
// resumed attempt records no worktree of its own, so its start is that of the attempt whose session
// it continues. Played through `decide` on the default deep-brew recipe.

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
  foundFindingsAttempt,
  retriedAttempt,
  roundRef,
  scheduledAttempt,
  startedAttempt,
  startedInSession,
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
const SECOND = 'd'.repeat(40);

const head: Event[] = [
  eventBuilders['batch.ordered']({
    batchId: 'b1',
    order: { issue: 100 },
    routeBy: '2026-12-31T00:00:00.000Z',
  }),
  recipeChosenBy.label({ batchId: 'b1', recipe: 'deep-brew', reason: 'a shared path' }),
];

/** The batch up to the Taster's findings, with FIRST the commit on the branch. */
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
  scheduledAttempt('mutants', 1),
  startedAttempt('mutants', 1, FIRST),
  succeededAttempt('mutants', 1),
  scheduledAttempt('taste', 1),
  startedAttempt('taste', 1, FIRST),
  foundFindingsAttempt('taste', 1),
];

/**
 * The attempts scheduled once the Cellarman's retry, which resumed the session of its findings
 * round's first attempt, succeeded on branch tip `tip`.
 */
const afterResumedRound = (tip: string): string[] => {
  const events: Event[] = [
    ...head,
    ...tasted,
    scheduledAttempt('implement', 2, { from: 'taste', why: 'findings' }),
    startedInSession('implement', 2, 'session-1', FIRST),
    failedBrewerAttempt('implement', 2),
    retriedAttempt('implement', 3),
    startedInSession('implement', 3, 'session-1'),
  ];
  const command: Command = {
    kind: 'finish',
    ...roundRef('implement', 3),
    ending: { kind: 'succeeded', output: null },
    tip,
  };
  const decision = decide(fold(events), command, context);
  assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  return decision.kind === 'accepted'
    ? decision.events.flatMap((event) =>
        event.type === 'step.scheduled' ? [`${event.stepId}#${event.attempt}`] : [],
      )
    : [];
};

describe('the step after a resumed Cellarman round (ADR 0514)', () => {
  it('goes straight back to the Tasters when the resumed attempt committed nothing', () => {
    assert.deepStrictEqual(afterResumedRound(FIRST), ['taste#2']);
  });

  it('runs the Finer when the resumed attempt committed (regression test)', () => {
    assert.deepStrictEqual(afterResumedRound(SECOND), ['fine#2']);
  });
});
