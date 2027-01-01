// The edges of what moves the tree between the step whose findings sent a Stuck Gauger round and the
// round itself, played through `decide` on the default deep-brew recipe: only an attempt
// that succeeded with a commit of its own moves it, and a step that never ran has no sender.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { type Context, decide } from '../../src/engine/decide.ts';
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
const SECOND = 'd'.repeat(40);

const head: Event[] = [
  eventBuilders['batch.ordered']({
    batchId: 'b1',
    order: { issue: 100 },
    routeBy: '2026-12-31T00:00:00.000Z',
  }),
  recipeChosenBy.label({ batchId: 'b1', recipe: 'deep-brew', reason: 'a shared path' }),
];

/** Brett's round, blocked by one surviving mutant beside an approving Taster, after the Cellarman's round that committed SECOND. */
const mutated: Event[] = [
  scheduledAttempt('gauge', 1),
  startedAttempt('gauge', 1, BASE),
  succeededAttempt('gauge', 1, FIRST),
  scheduledAttempt('implement', 1),
  startedAttempt('implement', 1, FIRST),
  succeededAttempt('implement', 1, SECOND),
  scheduledAttempt('mutants', 1),
  startedAttempt('mutants', 1, SECOND),
  foundFindingsAttempt('mutants', 1),
  scheduledAttempt('taste', 1),
  startedAttempt('taste', 1, SECOND),
  succeededAttempt('taste', 1),
];

/** The attempts that a person's skip of the batch Stuck after `events` schedules, in order. */
const afterSkip = (events: Event[]): string[] => {
  const decision = decide(
    fold([...head, ...events]),
    { kind: 'skip', batchId: 'b1', by: 'ada', via: 'terminal' },
    context,
  );
  assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  return (decision.kind === 'accepted' ? decision.events : []).flatMap((event) =>
    event.type === 'step.scheduled' ? [`${event.stepId}#${event.attempt}`] : [],
  );
};

/** The Gauger's round that Brett's findings sent, which blocked by its findings, after `between`. */
const stuckAtGauge = (between: Event[]): Event[] => {
  const events = [
    ...mutated,
    ...between,
    scheduledAttempt('gauge', 2, { from: 'mutants', why: 'findings' }),
    startedAttempt('gauge', 2, FIRST),
  ];
  const ended = decide(
    fold([...head, ...events]),
    {
      kind: 'finish',
      ...roundRef('gauge', 2),
      ending: { kind: 'blocked', blockerKind: 'findings', summary: 'The mutant is equivalent' },
    },
    context,
  );
  assert.equal(ended.kind, 'accepted', JSON.stringify(ended));
  return [...events, ...(ended.kind === 'accepted' ? ended.events : [])];
};

describe('a skip of a Stuck Gauger round a findings route sent, after other attempts succeeded', () => {
  it('goes on after Brett when a check succeeded since, which has no commit of its own', () => {
    const between = [
      scheduledAttempt('red', 2),
      startedAttempt('red', 2, SECOND),
      succeededAttempt('red', 2, undefined, true),
    ];
    assert.deepStrictEqual(afterSkip(stuckAtGauge(between)), ['open-pull-request#1']);
  });

  it('goes on after Brett when a brewer succeeded since with the commit it started at', () => {
    const between = [
      scheduledAttempt('implement', 2),
      startedAttempt('implement', 2, SECOND),
      succeededAttempt('implement', 2, SECOND),
    ];
    assert.deepStrictEqual(afterSkip(stuckAtGauge(between)), ['open-pull-request#1']);
  });

  it('goes to the red proof when a brewer succeeded since with a commit of its own', () => {
    const between = [
      scheduledAttempt('implement', 2),
      startedAttempt('implement', 2, SECOND),
      succeededAttempt('implement', 2, BASE),
    ];
    assert.deepStrictEqual(afterSkip(stuckAtGauge(between)), ['red#1']);
  });

  it('goes to the red proof from a stop at a step that never ran', () => {
    const stuck = eventBuilders['batch.stuck']({
      reason: { kind: 'blocked', stepId: 'gauge', blockerKind: 'environment', summary: 'No disk' },
      options: ['skip'],
    });
    assert.deepStrictEqual(afterSkip([stuck]), ['red#1']);
  });

  it('goes to the red proof from a stop that is not blocked, though Brett sent the round', () => {
    const exhausted = eventBuilders['batch.stuck']({
      reason: { kind: 'attempts_exhausted', stepId: 'gauge', attempts: 2, lastReason: 'no turns' },
      options: ['skip'],
    });
    const events = [
      ...mutated,
      scheduledAttempt('gauge', 2, { from: 'mutants', why: 'findings' }),
      startedAttempt('gauge', 2, FIRST),
      exhausted,
    ];
    assert.deepStrictEqual(afterSkip(events), ['red#1']);
  });

  it('goes on after Brett from a round a findings route sent that never started', () => {
    const stuck = eventBuilders['batch.stuck']({
      reason: { kind: 'blocked', stepId: 'gauge', blockerKind: 'environment', summary: 'No disk' },
      options: ['skip'],
    });
    const events = [
      ...mutated,
      scheduledAttempt('gauge', 2, { from: 'mutants', why: 'findings' }),
      stuck,
    ];
    assert.deepStrictEqual(afterSkip(events), ['open-pull-request#1']);
  });
});
