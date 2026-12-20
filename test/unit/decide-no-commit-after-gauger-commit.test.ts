// The steps after a Cellarman round that committed nothing, when a Gauger round that committed came
// before it: its worktree started at the commit the Gauger made, so no
// check has passed on that tree, and the Finer and green run on it as after a round with a commit.
// A round a merged-tree check sent back leaves the merge of the base on the branch though it
// committed nothing itself, so green reads the merged tree again: that is the check's rerun.
// Played through `decide` on the default deep-brew recipe.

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
import { baseTip, fixPullRequest, OPEN } from '../helpers/open-pull-request.ts';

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

/** The batch after the Cellarman's first round, the Finer and green that passed on FIRST. */
const built: Event[] = [
  eventBuilders['batch.ordered']({
    batchId: 'b1',
    order: { issue: 100 },
    routeBy: '2026-12-31T00:00:00.000Z',
  }),
  recipeChosenBy.label({ batchId: 'b1', recipe: 'deep-brew', reason: 'a shared path' }),
  scheduledAttempt('implement', 1),
  startedAttempt('implement', 1, BASE),
  succeededAttempt('implement', 1, FIRST),
  scheduledAttempt('fine', 1),
  startedAttempt('fine', 1, FIRST),
  succeededAttempt('fine', 1, FIRST),
  scheduledAttempt('green', 1),
  startedAttempt('green', 1, FIRST),
  succeededAttempt('green', 1, undefined, true),
];

/** The batch after Brett's surviving mutant sent it to the Gauger, whose round committed GAUGER. */
const gauged: Event[] = [
  ...built,
  scheduledAttempt('mutants', 1),
  startedAttempt('mutants', 1, FIRST),
  foundFindingsAttempt('mutants', 1),
  scheduledAttempt('gauge', 2, { from: 'mutants', why: 'findings' }),
  startedAttempt('gauge', 2, FIRST),
  succeededAttempt('gauge', 2, GAUGER),
  scheduledAttempt('red', 2),
  startedAttempt('red', 2, GAUGER),
  succeededAttempt('red', 2, undefined, true),
  scheduledAttempt('implement', 2),
  startedAttempt('implement', 2, GAUGER),
];

/** The attempts scheduled by the success of `stepId`'s attempt `attempt` on `tip`. */
const after = (events: Event[], stepId: string, attempt: number, tip: string): string[] => {
  const command: Command = {
    kind: 'finish',
    ...roundRef(stepId, attempt),
    ending: { kind: 'succeeded', output: null },
    tip,
  };
  const decision = decide(fold([...events]), command, context);
  assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  return decision.kind === 'accepted'
    ? decision.events.flatMap((event) =>
        event.type === 'step.scheduled' ? [`${event.stepId}#${event.attempt}`] : [],
      )
    : [];
};

describe('the steps after a Cellarman round with no commit, after a Gauger round that committed (#1415)', () => {
  it('runs the Finer next, as after a round with a commit (regression test)', () => {
    assert.deepStrictEqual(after(gauged, 'implement', 2, GAUGER), ['fine#2']);
  });

  it('runs green after a Finer that changed nothing, since green passed on no commit of the Gauger’s (regression test)', () => {
    const fining: Event[] = [
      ...gauged,
      succeededAttempt('implement', 2, GAUGER),
      scheduledAttempt('fine', 2),
      startedAttempt('fine', 2, GAUGER),
    ];
    assert.deepStrictEqual(after(fining, 'fine', 2, GAUGER), ['green#2']);
  });
});

describe('the steps after a Cellarman round a merged-tree check sent back, with no commit of his (#2057)', () => {
  /** The merge of the base at the round's start: the commit the round leaves. */
  const MERGE = 'f'.repeat(40);
  const sentBack: Event[] = [
    ...built,
    scheduledAttempt('implement', 2, {
      from: OPEN,
      why: 'pull_request',
      pullRequest: fixPullRequest,
      head: FIRST,
      cause: 'merged_check',
      tip: baseTip,
    }),
    startedAttempt('implement', 2, FIRST),
  ];

  it('runs green again on the merged tree, though it passed on the head the round started from', () => {
    assert.deepStrictEqual(after(sentBack, 'implement', 2, MERGE), ['fine#2']);
    const fining: Event[] = [
      ...sentBack,
      succeededAttempt('implement', 2, MERGE),
      scheduledAttempt('fine', 2),
      startedAttempt('fine', 2, MERGE),
    ];
    assert.deepStrictEqual(after(fining, 'fine', 2, MERGE), ['green#2']);
  });
});
