// What an answer to the open findings of a findings stop refuses beyond a wrong number, and what the
// fold keeps of two answers (ADR 0469). Pure: the events the engine decides are folded.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Command, type Context, decide, stuckOptions } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event, StuckReason } from '../../src/schemas/events.ts';
import { type FakeRecipe, fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import {
  findingsStopEvents,
  findingsStopReason,
  longName,
  noDeadline,
} from '../helpers/findings-stop.ts';

const at = '2026-10-15T12:00:00.000Z';
const recipe = (routes: FakeRecipe['routes'] = {}) =>
  fakeRecipe({ steps: ['implement', 'taste', 'tidy'], routes, maxRounds: 1, pullRequests: [] });
/** The recipe of the stop with its findings route, and the same recipe once it has lost it. */
const withRoute: Context = {
  now: new Date(at),
  reminderMs: 48 * hour,
  routingMs: hour,
  recipes: fakeRecipes({ stout: recipe({ taste: { findings: 'implement' } }) }),
};
const withoutRoute: Context = { ...withRoute, recipes: fakeRecipes({ stout: recipe() }) };
const answerFindings = (
  fix: number[],
  ignore: number[],
  more: { note?: string } = {},
): Command => ({
  kind: 'answer',
  batchId: 'b1',
  answers: [],
  findings: { fix, ignore },
  ...more,
  by: 'octocat',
  via: 'comment',
});
const refusedWith = (
  events: readonly Event[],
  command: Command,
  context: Context,
  reasonText: RegExp,
): void => {
  const decision = decide(fold(events), command, context);
  assert.equal(decision.kind, 'refused', JSON.stringify(decision));
  assert.match(decision.kind === 'refused' ? decision.reason : '', reasonText);
};
/** The stop of the helper with another reason and the options of its answer. */
const stoppedFor = (reason: StuckReason): Event[] => {
  const events = findingsStopEvents({ at });
  return [
    ...events.slice(0, -1),
    {
      type: 'batch.stuck',
      at,
      batchId: 'b1',
      reason,
      options: ['answer', 'retry', 'cancel'],
      remindAt: at,
    },
  ];
};

describe('the answer to the open findings of a findings stop, beyond its numbers (ADR 0469)', () => {
  it('offers no answer for a stop that lists only some of its open findings', () => {
    const some: StuckReason = {
      ...findingsStopReason(),
      roundsOut: { rounds: 1, open: [noDeadline, longName], more: 3 },
    };
    assert.deepStrictEqual(stuckOptions(some), ['retry', 'skip', 'recipe', 'rewind', 'cancel']);
  });

  it('refuses a note when no finding is marked fix, as no round reads it', () => {
    refusedWith(
      findingsStopEvents({ at }),
      answerFindings([], [1, 2], { note: 'Start with the poll' }),
      withRoute,
      /--note is for the fix round/,
    );
  });

  it('takes a note with a finding marked fix', () => {
    const decision = decide(
      fold(findingsStopEvents({ at })),
      answerFindings([1], [2], { note: 'Start with the poll' }),
      withRoute,
    );
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  });

  it('refuses a fix when the step has no findings route any more', () => {
    refusedWith(
      findingsStopEvents({ at }),
      answerFindings([1], [2]),
      withoutRoute,
      /step taste has no onFindings route any more/,
    );
  });

  it('goes on past the step for an ignore, whether or not it has a findings route', () => {
    const decision = decide(
      fold(findingsStopEvents({ at })),
      answerFindings([], [1, 2]),
      withoutRoute,
    );
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  });

  it('refuses findings for a stop that asks a question', () => {
    const asking: StuckReason = {
      kind: 'needs_input',
      stepId: 'taste',
      questions: [{ q: 'Keep it?', options: ['yes', 'no'], recommended: 'yes', whyBlocking: 'x' }],
    };
    refusedWith(stoppedFor(asking), answerFindings([1], [2]), withRoute, /no open findings/);
  });

  it('refuses findings for a stop blocked on something other than findings it lists', () => {
    const { roundsOut: _, ...unlisted } = findingsStopReason();
    refusedWith(stoppedFor(unlisted), answerFindings([1], [2]), withRoute, /no open findings/);
  });

  it('names every wrong number at once', () => {
    refusedWith(
      findingsStopEvents({ at }),
      answerFindings([1, 1, 4], [0]),
      withRoute,
      /finding 0 is not open; finding 1 is given more than once; finding 2 is in neither list; finding 4 is not open/,
    );
  });

  it('keeps the findings of two answers in the order they were ignored, each with who ignored it', () => {
    const stopped = findingsStopEvents({ at });
    const stuck = stopped.at(-1);
    assert.ok(stuck !== undefined);
    const resumed = (by: string, ignore: number[], fix: number[]): Event => ({
      type: 'batch.resumed',
      batchId: 'b1',
      by,
      via: 'terminal',
      action: 'answer',
      findings: { fix, ignore },
    });
    const batch = fold([
      ...stopped,
      resumed('ann', [2], [1]),
      stuck,
      resumed('bob', [1], []),
    ]).batches.get('b1');
    assert.deepStrictEqual(batch?.ignored, [
      { stepId: 'taste', by: 'ann', finding: longName },
      { stepId: 'taste', by: 'bob', finding: noDeadline },
    ]);
  });
});
