// Where a person's skip goes on from a Stuck Gauger whose round a findings route sent, played through
// `decide` on the default deep-brew recipe: a round that committed nothing goes on after the step
// that sent it, since recipe order would run the red proof on a tree the Gauger did not change. A
// round that committed, and a round no route sent, go on in recipe order. The status comment of such
// a stop says where a skip goes.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import type { Event } from '../../src/schemas/events.ts';
import {
  failedCheckAttempt,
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
const THIRD = 'e'.repeat(40);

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

/** The Cellarman's round that committed SECOND, the Finer after it and green, which passed on SECOND. */
const built: Event[] = [
  ...gauged,
  scheduledAttempt('implement', 1),
  startedAttempt('implement', 1, FIRST),
  succeededAttempt('implement', 1, SECOND),
  scheduledAttempt('fine', 1),
  startedAttempt('fine', 1, SECOND),
  succeededAttempt('fine', 1, SECOND),
  scheduledAttempt('green', 1),
  startedAttempt('green', 1, SECOND),
  succeededAttempt('green', 1, undefined, true),
];

/** Brett's round, blocked by one surviving mutant beside an approving Taster, which sends the batch back to the Gauger. */
const mutated: Event[] = [
  ...built,
  scheduledAttempt('mutants', 1),
  startedAttempt('mutants', 1, SECOND),
  foundFindingsAttempt('mutants', 1),
  scheduledAttempt('taste', 1),
  startedAttempt('taste', 1, SECOND),
  succeededAttempt('taste', 1),
];

/** The Cellarman's round blocked by a test it may not change, which sends the batch to the Gauger. */
const refused: Event[] = [
  ...gauged,
  scheduledAttempt('implement', 1),
  startedAttempt('implement', 1, FIRST),
  foundFindingsAttempt('implement', 1),
];

/** The events `decide` writes for `command` on the log `events`, which it accepts. */
const decided = (events: Event[], command: Parameters<typeof decide>[1]): readonly Event[] => {
  const decision = decide(fold([...head, ...events]), command, context);
  assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  return decision.kind === 'accepted' ? decision.events : [];
};

/**
 * The log of a batch Stuck at the Gauger's attempt `attempt`, which started at `startedAt` and ended
 * blocked by its findings, after `before`. As the driver records a blocked end, it carries no tip:
 * a blocked attempt never moves the batch's task tree.
 */
const stuckAtGauge = (before: Event[], attempt: number, startedAt: string): Event[] => {
  const events = [...before, startedAttempt('gauge', attempt, startedAt)];
  const ended = decided(events, {
    kind: 'finish',
    ...roundRef('gauge', attempt),
    ending: { kind: 'blocked', blockerKind: 'findings', summary: 'The mutant is equivalent' },
  });
  const stuck = fold([...head, ...events, ...ended]).batches.get('b1')?.lane;
  assert.equal(stuck?.kind, 'stuck', JSON.stringify(stuck));
  return [...events, ...ended];
};

/** The attempts that a person's skip of the Stuck batch `events` schedules, in order. */
const afterSkip = (events: Event[]): string[] =>
  decided(events, { kind: 'skip', batchId: 'b1', by: 'ada', via: 'terminal' }).flatMap((event) =>
    event.type === 'step.scheduled' ? [`${event.stepId}#${event.attempt}`] : [],
  );

// A routed Gauger round starts at the Gauger's own latest success, FIRST, never at the commit of the
// step that sent it, so no fixture below starts one anywhere else.
describe('a skip of a Stuck Gauger round a findings route sent, which committed nothing (ADR 0064)', () => {
  it("goes on after Brett and the Taster beside it, not to the red proof, when Brett's findings sent the round", () => {
    const round = [...mutated, scheduledAttempt('gauge', 2, { from: 'mutants', why: 'findings' })];
    assert.deepStrictEqual(afterSkip(stuckAtGauge(round, 2, FIRST)), ['open-pull-request#1']);
  });

  it("goes on to the Finer after the Cellarman, not to the red proof, when the Cellarman's findings sent the round", () => {
    const round = [
      ...refused,
      scheduledAttempt('gauge', 2, { from: 'implement', why: 'findings' }),
    ];
    assert.deepStrictEqual(afterSkip(stuckAtGauge(round, 2, FIRST)), ['fine#1']);
  });
});

describe('the status comment of a Stuck Gauger round a findings route sent', () => {
  /** The status comment's text for the batch Stuck after `events`. */
  const statusAfter = (events: Event[]): string[] => {
    const batch = fold([...head, ...events]).batches.get('b1');
    assert.ok(batch !== undefined);
    return renderStatus(batch).split('\n');
  };
  const sent = [...mutated, scheduledAttempt('gauge', 2, { from: 'mutants', why: 'findings' })];

  it("names the step the batch goes to in the skip option's line, after Brett's findings sent the round", () => {
    const lines = statusAfter(stuckAtGauge(sent, 2, FIRST));
    const option = lines.find((line) => line.startsWith('- `foedrum skip 100`'));
    assert.match(option ?? '', /\bopen-pull-request\b/);
  });

  it("names the step the batch goes to in the skip option of the Next line, after Brett's findings sent the round", () => {
    const lines = statusAfter(stuckAtGauge(sent, 2, FIRST));
    const next = lines.find((line) => line.startsWith('Next:'));
    assert.match(next ?? '', /`foedrum skip 100` \([^)]*\bopen-pull-request\b/);
  });

  it('keeps the skip option as it is for a first round that no route sent (regression test)', () => {
    const lines = statusAfter(stuckAtGauge([scheduledAttempt('gauge', 1)], 1, BASE));
    assert.ok(lines.includes('- `foedrum skip 100` (go on after the step)'), lines.join('\n'));
  });
});

describe('a skip of a Stuck Gauger round that goes on in recipe order', () => {
  it('goes to the red proof from a first round that no route sent (regression test)', () => {
    const first = [scheduledAttempt('gauge', 1)];
    assert.deepStrictEqual(afterSkip(stuckAtGauge(first, 1, BASE)), ['red#1']);
  });

  it("goes to the red proof from a round Brett's findings sent, when a step succeeded since Brett's attempt (regression test)", () => {
    // The Gauger's first attempt of the round committed THIRD and the red proof passed on it, so the
    // tree is no longer the one Brett found its survivor on; the round that follows starts at THIRD.
    const round = [
      ...mutated,
      scheduledAttempt('gauge', 2, { from: 'mutants', why: 'findings' }),
      startedAttempt('gauge', 2, FIRST),
      succeededAttempt('gauge', 2, THIRD),
      scheduledAttempt('red', 2),
      startedAttempt('red', 2, THIRD),
      succeededAttempt('red', 2, undefined, true),
      scheduledAttempt('gauge', 3, { from: 'mutants', why: 'findings' }),
    ];
    assert.deepStrictEqual(afterSkip(stuckAtGauge(round, 3, THIRD)), ['red#3']);
  });

  it('goes to the red proof from a round the red proof sent back by its failure (regression test)', () => {
    const round = [
      scheduledAttempt('gauge', 1),
      startedAttempt('gauge', 1, BASE),
      succeededAttempt('gauge', 1, FIRST),
      scheduledAttempt('red', 1),
      startedAttempt('red', 1, FIRST),
      failedCheckAttempt('red', 1),
      scheduledAttempt('gauge', 2, { from: 'red', why: 'failed' }),
    ];
    assert.deepStrictEqual(afterSkip(stuckAtGauge(round, 2, FIRST)), ['red#2']);
  });
});
