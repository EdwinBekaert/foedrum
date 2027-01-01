// `foedrum replay` names the agent a brewer attempt ran as at the end of its finished line, read from
// the session of the attempt's step.started; a check step has no session, so its line has no agent
// part.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatReplay } from '../../src/cli/replay.ts';
import { fold } from '../../src/engine/fold.ts';
import { Event } from '../../src/schemas/events.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import { attemptSessionEvent, eventBuilders } from '../helpers/events.ts';
import { crashed, id } from '../helpers/session-events.ts';

const deadlineAt = '2026-11-03T12:20:00.000Z';
const when = '2026-10-15T12:00:00.000Z';
const succeeded: StepOutcome = { kind: 'succeeded', output: null };

/** One attempt of `stepId`: `agent` is the agent of its session, none for a step with no session. */
interface Ran {
  stepId: string;
  agent?: string;
  /** The attempt's outcome; absent for an attempt that started and has not finished. */
  outcome?: StepOutcome;
}

/** `foedrum replay` of a batch whose steps ran as `ran` says, each as attempt 1 after the other. */
const replayOf = (...ran: Ran[]): string => {
  const events: Event[] = [
    eventBuilders['batch.ordered']({ batchId: '1-1', order: { issue: 1 }, routeBy: deadlineAt }),
    ...ran.flatMap(({ stepId, agent, outcome }, index): Event[] => {
      const at = { batchId: '1-1', stepId, attempt: 1 };
      return [
        eventBuilders['step.scheduled']({ ...at, deadlineAt }),
        eventBuilders['step.started']({
          at: when,
          ...at,
          ...(agent === undefined
            ? {}
            : { session: { id: id(index), agent, worktree: `work/1-1/${stepId}/1` } }),
        }),
        ...(outcome === undefined
          ? []
          : [eventBuilders['step.finished']({ at: when, ...at, outcome })]),
      ];
    }),
  ].map((event) => Event.parse(event));
  const batch = fold(events).batches.get('1-1');
  assert.ok(batch);
  return formatReplay(
    batch,
    events.map((event, i) => ({ id: i + 1, event })),
  );
};

/** The line of step `stepId` in the steps section. */
const stepLine = (replay: string, stepId: string): string =>
  replay.split('\n').find((line) => new RegExp(`^ {4}${stepId} {2,}#1 `).test(line)) ?? '';

describe('foedrum replay, the agent of a finished brewer attempt (ADR 1671d)', () => {
  it('ends the finished line of a claude_api attempt with ", agent claude_api"', () => {
    const line = stepLine(
      replayOf({ stepId: 'plan', agent: 'claude_api', outcome: succeeded }),
      'plan',
    );
    assert.match(line, /^ {4}plan {2,}#1 finished: succeeded, agent claude_api$/);
  });

  it('ends the finished line of a claude_sub attempt with ", agent claude_sub"', () => {
    const line = stepLine(
      replayOf({ stepId: 'plan', agent: 'claude_sub', outcome: succeeded }),
      'plan',
    );
    assert.match(line, /^ {4}plan {2,}#1 finished: succeeded, agent claude_sub$/);
  });

  it('names the agent an attempt asked for beside the one it ran on, when they differ', () => {
    const at = { batchId: '1-1', stepId: 'plan', attempt: 1 };
    const events = [
      eventBuilders['batch.ordered']({ batchId: '1-1', order: { issue: 1 }, routeBy: deadlineAt }),
      eventBuilders['step.scheduled']({ ...at, deadlineAt }),
      eventBuilders['step.started']({
        at: when,
        ...at,
        session: {
          id: id(1),
          agent: 'claude_api',
          asked: 'claude_sub',
          worktree: 'work/1-1/plan/1',
        },
      }),
      eventBuilders['step.finished']({ at: when, ...at, outcome: succeeded }),
    ].map((event) => Event.parse(event));
    const batch = fold(events).batches.get('1-1');
    assert.ok(batch);

    const text = formatReplay(
      batch,
      events.map((event, i) => ({ id: i + 1, event })),
    );

    assert.match(
      stepLine(text, 'plan'),
      /finished: succeeded, agent claude_api\b.*\basked(?: for)?:? claude_sub\b/,
    );
  });

  it('puts the agent after the outcome’s own text of a failed attempt', () => {
    const line = stepLine(
      replayOf({ stepId: 'plan', agent: 'claude_api', outcome: crashed }),
      'plan',
    );
    assert.match(line, /^ {4}plan {2,}#1 finished: failed: .+, agent claude_api$/);
  });

  it('names the agent of each attempt of a step by its own session', () => {
    const events: Event[] = [
      eventBuilders['batch.ordered']({ batchId: '1-1', order: { issue: 1 }, routeBy: deadlineAt }),
      ...[1, 2].flatMap((attempt): Event[] => {
        const at = { batchId: '1-1', stepId: 'plan', attempt };
        return [
          eventBuilders['step.scheduled']({ ...at, deadlineAt }),
          eventBuilders['step.started']({
            at: when,
            ...at,
            session: {
              id: id(attempt),
              agent: attempt === 1 ? 'claude_sub' : 'claude_api',
              worktree: `work/1-1/plan/${attempt}`,
            },
          }),
          eventBuilders['step.finished']({ at: when, ...at, outcome: succeeded }),
        ];
      }),
    ].map((event) => Event.parse(event));
    const batch = fold(events).batches.get('1-1');
    assert.ok(batch);
    const text = formatReplay(
      batch,
      events.map((event, i) => ({ id: i + 1, event })),
    );
    const line = text.split('\n').find((l) => /^ {4}plan {2,}#1 /.test(l)) ?? '';
    assert.match(
      line,
      /^ {4}plan {2,}#1 finished: succeeded, agent claude_sub; #2 finished: succeeded, agent claude_api$/,
    );
  });

  /**
   * `foedrum replay` of a batch whose attempt plan#1 started with no session id, as an agent that
   * picks its own has none then; `sessionId` is the id an event recorded after, if one came.
   */
  const lateReplayOf = (sessionId?: string): string => {
    const at = { batchId: '1-1', stepId: 'plan', attempt: 1 };
    const session = { agent: 'other_sub', worktree: 'work/1-1/plan/1' };
    const events = [
      eventBuilders['batch.ordered']({ batchId: '1-1', order: { issue: 1 }, routeBy: deadlineAt }),
      eventBuilders['step.scheduled']({ ...at, deadlineAt }),
      eventBuilders['step.started']({
        at: when,
        ...at,
        session: session as typeof session & { id: string },
      }),
      ...(sessionId === undefined ? [] : [attemptSessionEvent({ at: when, ...at, sessionId })]),
      eventBuilders['step.finished']({ at: when, ...at, outcome: succeeded }),
    ];
    assert.deepStrictEqual(
      events.filter((event) => !Event.safeParse(event).success).map((event) => event.type),
      [],
      'events the log does not take',
    );
    const batch = fold(events).batches.get('1-1');
    assert.ok(batch);
    return formatReplay(
      batch,
      events.map((event, i) => ({ id: i + 1, event })),
    );
  };

  it('prints the event that gives a session its id on a line of its own, with type, step, attempt and id', () => {
    const lines = lateReplayOf('other-7')
      .split('\n')
      .filter((line) => /^ *\d+ +attempt\.session /.test(line));
    assert.equal(lines.length, 1, lines.join('\n'));
    for (const field of ['"stepId":"plan"', '"attempt":1', '"sessionId":"other-7"']) {
      assert.ok(lines[0]?.includes(field), `${field} is not in ${lines[0]}`);
    }
  });

  for (const [what, sessionId] of [
    ['whose id came after its start', 'other-7'],
    ['whose id never came', undefined],
  ] as const) {
    it(`ends the finished line of an attempt ${what} with its agent`, () => {
      assert.match(
        stepLine(lateReplayOf(sessionId), 'plan'),
        /^ {4}plan {2,}#1 finished: succeeded, agent other_sub$/,
      );
    });
  }

  it('gives a check step’s finished line no agent part: regression test', () => {
    const text = replayOf(
      { stepId: 'plan', agent: 'claude_api', outcome: succeeded },
      { stepId: 'check', outcome: succeeded },
    );
    assert.match(stepLine(text, 'check'), /^ {4}check {2,}#1 finished: succeeded$/);
  });

  it('gives a started attempt’s line no agent part, though its session is known: regression test', () => {
    const line = stepLine(replayOf({ stepId: 'plan', agent: 'claude_api' }), 'plan');
    assert.match(line, /^ {4}plan {2,}#1 started$/);
  });
});
