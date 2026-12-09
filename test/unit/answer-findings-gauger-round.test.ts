// The code findings a person's answer leaves waiting while the Gauger's round runs first go to the
// code round only when that Gauger round succeeds: a Gauger round that fails, and a Gauger round a
// rewind schedules instead, hand them to no round, and a later findings round of the step that
// stopped never takes them for its own. Pure: the events the engine decides are folded.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Context, Ending } from '../../src/engine/decide.ts';
import { fold, inFixRound } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { answerFindings } from '../helpers/answer-findings.ts';
import { eventBuilders } from '../helpers/events.ts';
import {
  accepted,
  at,
  onCode,
  onTest,
  scheduledBy,
  stopWithOpenFindings,
  withGauger,
} from '../helpers/gauger-answer-stop.ts';
import { stored } from '../helpers/stored-finding.ts';

const on: Context = withGauger({}, 5);
const batchId = 'b1';
const sha = 'c'.repeat(40);
const retaste = { ...onCode, line: 40, why: 'the poll has no deadline in its retry either' };

/** The attempt of `stepId` `events` schedule last, and the events that start it. */
const started = (events: readonly Event[], stepId: string) => {
  const scheduled = scheduledBy(events).findLast((event) => event.stepId === stepId);
  assert.ok(scheduled !== undefined, `${stepId} is scheduled`);
  const { attempt } = scheduled;
  const start = eventBuilders['step.started']({ at, batchId, stepId, attempt });
  return { attempt, start };
};
/** `events` with the attempt of `stepId` they scheduled last started and then ended as `ending`. */
const ended = (events: readonly Event[], stepId: string, ending: Ending): Event[] => {
  const { attempt, start } = started(events, stepId);
  const before = [...events, start];
  return [...before, ...accepted(before, { kind: 'finish', batchId, stepId, attempt, ending }, on)];
};
const succeeded = { kind: 'succeeded', output: null } as const;
const failed = { kind: 'failed', retryable: false, reason: 'the Gauger could not run' } as const;

/** The stop answered with a fix on both findings, the first being the Gauger's. */
const answered = (): Event[] => {
  const stop = stopWithOpenFindings();
  return [...stop, ...accepted(stop, answerFindings([1, 2], [], { gauger: [1] }), on)];
};
/** The answer whose Gauger round failed, and the person rewound the batch to `toStepId`. */
const rewoundAfterFailure = (toStepId = 'gauge'): Event[] => {
  const failedRound = ended(answered(), 'gauge', failed);
  return [
    ...failedRound,
    ...accepted(
      failedRound,
      {
        kind: 'rewind',
        batchId,
        toStepId,
        shas: { 'acme/api': sha },
        by: 'octocat',
        via: 'comment',
      },
      on,
    ),
  ];
};
const batchOf = (events: readonly Event[]) => {
  const batch = fold(events).batches.get(batchId);
  assert.ok(batch !== undefined, 'the batch is folded');
  return batch;
};

describe('the code findings a person’s answer leaves waiting for the Gauger’s round (ADR 0506)', () => {
  it('goes to the code round, as the fix round, when the Gauger round the answer scheduled succeeds', () => {
    const events = ended(answered(), 'gauge', succeeded);
    const code = scheduledBy(events).findLast(({ stepId }) => stepId === 'implement');
    assert.ok(code !== undefined, 'the code round is scheduled');
    assert.deepStrictEqual(code.route, { from: 'taste', why: 'findings' });
    const batch = batchOf(events);
    assert.equal(inFixRound(batch, 'implement', code.attempt), true);
    assert.deepStrictEqual(batch.fixing?.findings, [stored(onCode)]);
  });

  it('schedules no code round when the Gauger round the answer scheduled fails', () => {
    const events = ended(answered(), 'gauge', failed);
    const afterAnswer = events.slice(answered().length);
    assert.ok(
      afterAnswer.some(({ type }) => type === 'batch.stuck'),
      'the failed round stops the batch',
    );
    assert.deepStrictEqual(
      scheduledBy(afterAnswer).filter(({ stepId }) => stepId === 'implement'),
      [],
    );
  });

  it('gives a rewound Gauger round that succeeds no code round with the waiting findings', () => {
    const rewound = rewoundAfterFailure();
    const events = ended(rewound, 'gauge', succeeded);
    const code = scheduledBy(events.slice(rewound.length)).filter(
      ({ stepId }) => stepId === 'implement',
    );
    // The rewound run goes on along the recipe's line, where no route sends the answer's findings.
    assert.deepStrictEqual(
      code.map(({ route }) => route),
      [undefined],
    );
    assert.equal(inFixRound(batchOf(events), 'implement', code[0]?.attempt ?? 0), false);
  });

  it('gives a step other than the Gauger that succeeds in the rewound run no code round with them', () => {
    const rewound = rewoundAfterFailure('implement');
    const events = ended(rewound, 'implement', succeeded);
    // The step that succeeded is not the Gauger's round: the run goes on to taste, and the answer's
    // code findings are handed to no implement round.
    assert.deepStrictEqual(
      scheduledBy(events.slice(rewound.length)).map(({ stepId, route }) => [stepId, route]),
      [['taste', undefined]],
    );
  });

  it('drops them once a rewind schedules another step in place, so a Gauger round rewound after it hands on none', () => {
    // The Gauger's round failed; the person rewound to implement, whose attempt failed in turn, and
    // then rewound to the Gauger. The attempt of implement between the two is not the Gauger's round:
    // the answer's code findings are gone by the time the Gauger succeeds again.
    const toImplement = rewoundAfterFailure('implement');
    const failedImplement = ended(toImplement, 'implement', failed);
    const rewound = [
      ...failedImplement,
      ...accepted(
        failedImplement,
        {
          kind: 'rewind',
          batchId,
          toStepId: 'gauge',
          shas: { 'acme/api': sha },
          by: 'octocat',
          via: 'comment',
        },
        on,
      ),
    ];
    const events = ended(rewound, 'gauge', succeeded);
    const code = scheduledBy(events.slice(rewound.length)).filter(
      ({ stepId }) => stepId === 'implement',
    );
    assert.deepStrictEqual(
      code.map(({ route }) => route),
      [undefined],
    );
    assert.equal(inFixRound(batchOf(events), 'implement', code[0]?.attempt ?? 0), false);
  });

  it('leaves the Gauger’s round as the fix round when an attempt of another step is scheduled in place', () => {
    const gauge = scheduledBy(answered()).findLast(({ stepId }) => stepId === 'gauge');
    assert.ok(gauge !== undefined, 'the Gauger is scheduled');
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
      const { fixing } = batchOf(events);
      const label = JSON.stringify(mark);
      // The unrelated attempt is no fix round: the answer's findings and round are as they were.
      assert.deepStrictEqual(fixing?.findings, [stored(onTest)], label);
      assert.deepStrictEqual(fixing?.scheduled, { stepId: 'gauge', attempt: gauge.attempt }, label);
    }
  });

  it('does not take them for the findings round of the step that stopped, later in the rewound run', () => {
    let events = ended(rewoundAfterFailure(), 'gauge', succeeded);
    events = ended(events, 'implement', succeeded);
    events = ended(events, 'taste', {
      kind: 'blocked',
      blockerKind: 'findings',
      summary: 'the Taster asks for changes',
      findings: [{ ...retaste }],
    });
    const round = scheduledBy(events).findLast(({ stepId }) => stepId === 'implement');
    assert.deepStrictEqual(round?.route, { from: 'taste', why: 'findings' });
    assert.equal(inFixRound(batchOf(events), 'implement', round?.attempt ?? 0), false);
  });
});
