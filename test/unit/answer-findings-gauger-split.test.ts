// How a person's answer splits its fixes between the Gauger's round and the code round: what the
// event records, the step whose findings route is the Gauger itself, a skipped step, and the
// attempts in place of the Gauger's round that keep the code findings waiting.
// Pure: the events the engine decides are folded.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Context } from '../../src/engine/decide.ts';
import { fold, inFixRound } from '../../src/engine/fold.ts';
import { ONLY_WHEN_SENT } from '../../src/engine/recipes.ts';
import { Event } from '../../src/schemas/events.ts';
import { answerFindings } from '../helpers/answer-findings.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { batchId, batchOf, ended } from '../helpers/gauger-answer-run.ts';
import {
  accepted,
  at,
  onCode,
  onTest,
  refusedWith,
  scheduledBy,
  stopWithOpenFindings,
  withGauger,
} from '../helpers/gauger-answer-stop.ts';
import { stored } from '../helpers/stored-finding.ts';

const on: Context = withGauger({}, 5);
const succeeded = { kind: 'succeeded', output: null } as const;
const resumedBy = (events: readonly Event[]) =>
  events.flatMap((event) => (event.type === 'batch.resumed' ? [event] : []));
/** The stop answered with a fix on both findings, the first being the Gauger's. */
const answered = (note?: string): Event[] => {
  const stop = stopWithOpenFindings();
  const command = answerFindings([1, 2], [], {
    gauger: [1],
    ...(note === undefined ? {} : { note }),
  });
  return [...stop, ...accepted(stop, command, on)];
};

describe('what an answer records of the Gauger’s fixes (ADR 0506)', () => {
  it('records the Gauger’s numbers when the code findings wait for its round, and folds them as waiting', () => {
    const events = answered('keep the poll’s deadline');
    assert.deepStrictEqual(resumedBy(events).at(-1)?.findings, {
      fix: [1, 2],
      ignore: [],
      gauger: [1],
    });
    assert.deepStrictEqual(batchOf(events).fixing, {
      stepId: 'taste',
      findings: [stored(onTest)],
      later: [stored(onCode)],
      note: 'keep the poll’s deadline',
      scheduled: { stepId: 'gauge', attempt: 1 },
    });
  });

  it('records no Gauger’s numbers when every fix is the Gauger’s', () => {
    const stop = stopWithOpenFindings();
    const events = accepted(stop, answerFindings([1], [2], { gauger: [1] }), on);
    assert.deepStrictEqual(resumedBy(events)[0]?.findings, { fix: [1], ignore: [2] });
  });

  it('takes a Gauger finding marked ignore for no fix of the Gauger', () => {
    const stop = stopWithOpenFindings();
    const events = accepted(stop, answerFindings([2], [1], { gauger: [1] }), on);
    assert.deepStrictEqual(resumedBy(events)[0]?.findings, { fix: [2], ignore: [1] });
  });

  it('takes every fix in one round when the findings route is the Gauger itself', () => {
    const gaugerRoute: Context = {
      ...on,
      recipes: fakeRecipes({
        stout: fakeRecipe({
          steps: ['gauge', 'implement', 'taste', 'tidy'],
          routes: { taste: { findings: 'gauge' } },
          proven: 'gauge',
          pullRequests: [],
        }),
      }),
    };
    const stop = stopWithOpenFindings();
    const events = accepted(stop, answerFindings([1, 2], [], { gauger: [1] }), gaugerRoute);
    assert.deepStrictEqual(resumedBy(events)[0]?.findings, { fix: [1, 2], ignore: [] });
    assert.deepStrictEqual(
      scheduledBy(events).map(({ stepId }) => stepId),
      ['gauge'],
    );
    const batch = batchOf([...stop, ...events]);
    assert.deepStrictEqual(batch.fixing?.findings, [stored(onTest), stored(onCode)]);
    assert.equal(batch.fixing?.later, undefined);
  });
});

describe('an answer whose findings route goes back to a skipped step (ADR 0506)', () => {
  const skipped = (): Event[] => {
    const stop = stopWithOpenFindings();
    return [
      ...stop.slice(0, -1),
      eventBuilders['step.skipped']({ batchId, stepId: 'implement', when: 'recipe.implement' }),
      ...stop.slice(-1),
    ];
  };

  it('is refused when the code findings wait for the Gauger’s round, and nothing is recorded', () => {
    refusedWith(
      skipped(),
      answerFindings([1, 2], [], { gauger: [1] }),
      on,
      /implement.*which was skipped.*ignore.*rewind.*recipe/,
    );
  });

  it('is accepted when every fix is the Gauger’s, which the skipped step does not take', () => {
    const events = accepted(skipped(), answerFindings([1], [2], { gauger: [1] }), on);
    assert.deepStrictEqual(
      scheduledBy(events).map(({ stepId }) => stepId),
      ['gauge'],
    );
  });

  it('goes back to a step passed over because it runs only when sent, as the findings route itself does (ADR 1402)', () => {
    const sentOnly = withGauger({ implement: ONLY_WHEN_SENT }, 5);
    const events = accepted(skipped(), answerFindings([2], [1]), sentOnly);
    assert.deepStrictEqual(
      scheduledBy(events).map(({ stepId }) => stepId),
      ['implement'],
    );
  });

  it('sends the Gauger’s fixes to a Gauger step passed over because it runs only when sent (ADR 1402)', () => {
    const stop = stopWithOpenFindings();
    const gaugeSentOnly: Event[] = [
      ...stop.slice(0, -1),
      eventBuilders['step.skipped']({ batchId, stepId: 'gauge', when: ONLY_WHEN_SENT }),
      ...stop.slice(-1),
    ];
    const sentOnly = withGauger({ gauge: ONLY_WHEN_SENT }, 5);
    const events = accepted(gaugeSentOnly, answerFindings([1], [2], { gauger: [1] }), sentOnly);
    assert.deepStrictEqual(
      scheduledBy(events).map(({ stepId }) => stepId),
      ['gauge'],
    );
  });
});

describe('an attempt in place of the Gauger’s round that keeps the code findings waiting (ADR 0506)', () => {
  const retryable = {
    kind: 'failed',
    retryable: true,
    reason: 'the Gauger lost its session',
  } as const;
  const question = {
    q: 'Which poll?',
    options: ['the long poll', 'the short poll'],
    recommended: 'the long poll',
    whyBlocking: 'the order names two',
  };
  const codeRoundAfter = (events: readonly Event[]) => {
    const code = scheduledBy(events).findLast(({ stepId }) => stepId === 'implement');
    assert.deepStrictEqual(code?.route, { from: 'taste', why: 'findings' });
    const batch = batchOf(events);
    assert.equal(inFixRound(batch, 'implement', code?.attempt ?? 0), true);
    assert.deepStrictEqual(batch.fixing?.findings, [stored(onCode)]);
  };

  it('hands the code findings on after a retry of the Gauger’s round that succeeds', () => {
    const retried = ended(answered(), 'gauge', retryable, on);
    const retry = scheduledBy(retried).findLast(({ stepId }) => stepId === 'gauge');
    assert.equal(retry?.retry, true);
    const batch = batchOf(retried);
    assert.deepStrictEqual(batch.fixing?.later, [stored(onCode)]);
    assert.equal(inFixRound(batch, 'gauge', retry?.attempt ?? 0), true);
    codeRoundAfter(ended(retried, 'gauge', succeeded, on));
  });

  it('hands the code findings on after the Gauger’s round answered its questions and succeeded', () => {
    const asked = ended(answered(), 'gauge', { kind: 'needs_input', questions: [question] }, on);
    const answer = accepted(
      asked,
      {
        kind: 'answer',
        batchId,
        answers: [{ q: question.q, answer: 'the long poll' }],
        by: 'octocat',
        via: 'comment',
      },
      on,
    );
    const events = [...asked, ...answer];
    const round = scheduledBy(events).findLast(({ stepId }) => stepId === 'gauge');
    assert.equal(round?.answered, true);
    assert.deepStrictEqual(batchOf(events).fixing?.later, [stored(onCode)]);
    codeRoundAfter(ended(events, 'gauge', succeeded, on));
  });

  it('hands the code findings on after a resume that schedules the Gauger’s round again, as rewound', () => {
    const events: Event[] = [
      ...answered(),
      eventBuilders['step.scheduled']({
        batchId,
        stepId: 'gauge',
        attempt: 2,
        deadlineAt: at,
        rewound: true,
      }),
    ];
    assert.deepStrictEqual(batchOf(events).fixing?.later, [stored(onCode)]);
    codeRoundAfter(ended(events, 'gauge', succeeded, on));
  });

  it('drops them once an attempt of another step is scheduled in place, whatever it is marked as', () => {
    const marks = [{ retry: true }, { answered: true }, { rewound: true }] as const;
    for (const mark of marks) {
      const events: Event[] = [
        ...answered(),
        eventBuilders['step.scheduled']({
          batchId,
          stepId: 'implement',
          attempt: 3,
          deadlineAt: at,
          ...mark,
        }),
      ];
      assert.equal(batchOf(events).fixing?.later, undefined, JSON.stringify(mark));
    }
  });
});

describe('a batch.resumed event that names the Gauger’s findings (ADR 0506)', () => {
  const resumed = (findings: { fix: number[]; ignore: number[]; gauger: number[] }) =>
    eventBuilders['batch.resumed']({
      batchId,
      by: 'octocat',
      via: 'comment',
      action: 'answer',
      findings,
    });

  it('is read when they are among the fixes', () => {
    assert.equal(Event.safeParse(resumed({ fix: [1, 2], ignore: [], gauger: [2] })).success, true);
  });

  it('is refused when one is not among the fixes, with the path of the findings', () => {
    const read = Event.safeParse(resumed({ fix: [1], ignore: [2], gauger: [2] }));
    assert.equal(read.success, false);
    assert.deepStrictEqual(
      read.error?.issues.map(({ path }) => path),
      [['findings']],
    );
  });
});

describe('the folded state of an answer’s waiting findings (ADR 0506)', () => {
  it('has none waiting for an answer that fixes no finding of the Gauger’s', () => {
    const stop = stopWithOpenFindings();
    const events = [...stop, ...accepted(stop, answerFindings([1, 2], []), on)];
    assert.equal(fold(events).batches.get(batchId)?.fixing?.later, undefined);
  });
});
