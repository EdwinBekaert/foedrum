// What an answer to the open findings of a findings stop refuses beyond a wrong number, and what the
// fold keeps of two answers. Pure: the events the engine decides are folded.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { earlierFindingsInput, earlierRoundsOf } from '../../src/brewers/attempt-rounds.ts';
import { type Command, type Context, decide, stuckOptions } from '../../src/engine/decide.ts';
import { type Batch, fold } from '../../src/engine/fold.ts';
import { stepReports } from '../../src/engine/pull-request.ts';
import type { Event, StuckReason } from '../../src/schemas/events.ts';
import { answerFindings } from '../helpers/answer-findings.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { type FakeRecipe, fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import {
  findingsStopEvents,
  findingsStopReason,
  longName,
  noDeadline,
} from '../helpers/findings-stop.ts';
import { stored } from '../helpers/stored-finding.ts';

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
    eventBuilders['batch.stuck']({
      at,
      batchId: 'b1',
      reason,
      options: ['answer', 'retry', 'cancel'],
      remindAt: at,
    }),
  ];
};

describe('the answer to the open findings of a findings stop, beyond its numbers (ADR 0469)', () => {
  it('offers no answer for a stop that lists only some of its open findings', () => {
    const some: StuckReason = {
      ...findingsStopReason(),
      roundsOut: { rounds: 1, open: [stored(noDeadline), stored(longName)], more: 3 },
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

  it('refuses a fix whose route goes back to a skipped step, naming the other ways on, and records nothing', () => {
    // A docs step before implement whose when was false: taste's findings route goes back to it.
    const skippedRoute: Context = {
      ...withRoute,
      recipes: fakeRecipes({
        stout: fakeRecipe({
          steps: ['docs', 'implement', 'taste', 'tidy'],
          routes: { taste: { findings: 'docs' } },
          skips: { docs: 'recipe.docs' },
          maxRounds: 1,
          pullRequests: [],
        }),
      }),
    };
    const [ordered, chosen, ...rest] = findingsStopEvents({ at });
    assert.ok(ordered !== undefined && chosen !== undefined);
    const events: Event[] = [
      ordered,
      chosen,
      eventBuilders['step.skipped']({ batchId: 'b1', stepId: 'docs', when: 'recipe.docs' }),
      ...rest,
    ];
    refusedWith(
      events,
      answerFindings([1], [2]),
      skippedRoute,
      /step docs.*was skipped.*ignore.*rewind.*recipe/,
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
    const resumed = (by: string, ignore: number[], fix: number[]) =>
      eventBuilders['batch.resumed']({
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
      { stepId: 'taste', by: 'ann', finding: stored(longName) },
      { stepId: 'taste', by: 'bob', finding: stored(noDeadline) },
    ]);
  });
});

describe('what a mixed answer leaves for the rounds after it (ADR 0469)', () => {
  /** The batch after `fix 1 ignore 2` and the events a later round adds. */
  const afterMixed = (...later: Event[]): Batch => {
    const stopped = findingsStopEvents({ at });
    const decision = decide(fold(stopped), answerFindings([1], [2]), withRoute);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    const events = decision.kind === 'accepted' ? decision.events : [];
    const batch = fold([...stopped, ...events, ...later]).batches.get('b1');
    assert.ok(batch !== undefined);
    return batch;
  };
  const scheduled = (stepId: string, attempt: number, route?: { from: string; why: 'findings' }) =>
    eventBuilders['step.scheduled']({
      batchId: 'b1',
      stepId,
      attempt,
      deadlineAt: at,
      ...(route === undefined ? {} : { route }),
    });
  /** Attempt `attempt` of `stepId` started and succeeded with a plain out doc. */
  const passed = (stepId: string, attempt: number): Event[] => [
    eventBuilders['step.started']({ at, batchId: 'b1', stepId, attempt }),
    eventBuilders['step.finished']({
      at,
      batchId: 'b1',
      stepId,
      attempt,
      outcome: {
        kind: 'succeeded',
        output: { status: 'done', summary: `${stepId} passed`, assumptions: [] },
      },
    }),
  ];

  it('shows the Taster the ignored finding as ignored by who ignored it, and the other as open', () => {
    const { text } = earlierFindingsInput(
      'taste',
      earlierRoundsOf(afterMixed(), { batchId: 'b1', stepId: 'taste', attempt: 3 }),
    );
    // Both rounds of the stop held both findings.
    const ignored = text.match(/the helper has a long name\n {2}ignored by octocat/g);
    assert.equal(ignored?.length, 2, text);
    assert.equal(text.match(/the poll has no deadline\n {2}open/g)?.length, 2, text);
  });

  it('reports a step whose fix round passed once, with the ignored finding in its report', () => {
    const batch = afterMixed(
      ...passed('implement', 3),
      scheduled('taste', 3),
      ...passed('taste', 3),
    );
    const reports = stepReports(batch).filter(({ stepId }) => stepId === 'taste');
    assert.deepStrictEqual(reports, [
      {
        stepId: 'taste',
        summary: 'taste passed',
        assumptions: [],
        ignored: [{ stepId: 'taste', by: 'octocat', finding: stored(longName) }],
      },
    ]);
  });

  it('reports a step the answer left unfinished once, as the blocked one', () => {
    const reports = stepReports(afterMixed()).filter(({ stepId }) => stepId === 'taste');
    assert.equal(reports.length, 1);
    assert.equal(reports[0]?.ignored?.length, 1);
  });

  it('keeps the ignored findings and the fix list behind a recipe choice, as a rewind does and as the merge brief keeps the commits of every run', () => {
    const batch = afterMixed(
      recipeChosenBy.label({ batchId: 'b1', recipe: 'stout', reason: 'a person chose' }),
    );
    assert.deepStrictEqual(batch.ignored, [
      { stepId: 'taste', by: 'octocat', finding: stored(longName) },
    ]);
    assert.deepStrictEqual(batch.fixing?.findings, [stored(noDeadline)]);
    assert.equal(stepReports(batch).filter(({ ignored }) => ignored !== undefined).length, 1);
  });

  describe('ties the fix answer to the round it schedules', () => {
    const fixing = (...later: Event[]) => afterMixed(...later).fixing;

    it('to the findings round of the step that stopped', () => {
      assert.deepStrictEqual(fixing()?.scheduled, { stepId: 'implement', attempt: 3 });
    });

    it('not to a round that has no route', () => {
      const batch = fold([
        ...findingsStopEvents({ at }),
        eventBuilders['batch.resumed']({
          batchId: 'b1',
          by: 'octocat',
          via: 'comment',
          action: 'answer',
          findings: { fix: [1], ignore: [2] },
        }),
        scheduled('implement', 3),
      ]).batches.get('b1');
      assert.equal(batch?.fixing?.scheduled, undefined);
    });

    it('not to a findings round of another step', () => {
      const batch = fold([
        ...findingsStopEvents({ at }),
        eventBuilders['batch.resumed']({
          batchId: 'b1',
          by: 'octocat',
          via: 'comment',
          action: 'answer',
          findings: { fix: [1], ignore: [2] },
        }),
        scheduled('implement', 3, { from: 'tidy', why: 'findings' }),
      ]).batches.get('b1');
      assert.equal(batch?.fixing?.scheduled, undefined);
    });

    it('only to the first round, not to one that follows it', () => {
      assert.deepStrictEqual(
        fixing(scheduled('implement', 4, { from: 'taste', why: 'findings' }))?.scheduled,
        { stepId: 'implement', attempt: 3 },
      );
    });
  });
});
