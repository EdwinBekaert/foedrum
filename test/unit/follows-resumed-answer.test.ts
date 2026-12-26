// Which starts-again line a fresh retry of an answered attempt gets when that attempt resumed the
// session that asked: "was continued" only when claude started the resumed session, as resumeOf
// asks of the attempt before a retry. Plain events through
// startsAgainOf.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { startsAgainOf } from '../../src/brewers/attempt-notes.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { question } from '../helpers/fake-brewer-runner.ts';
import {
  batchOf,
  claude,
  crashed,
  deadlineAt,
  fresh,
  id,
  plan,
  scheduled,
  worktree,
} from '../helpers/session-events.ts';

const at = '2026-10-15T12:00:00.000Z';
const notContinued = /could not be continued/;
const continued = /was continued, and that attempt failed/;

/** Answered attempt 2 of plan, which resumed the session of attempt 1 and started. */
const resumedStart: Event[] = [
  eventBuilders['step.scheduled']({ ...plan(2), deadlineAt, answered: true }),
  eventBuilders['step.started']({
    at,
    ...plan(2),
    session: { id: id(1), agent: 'claude_sub', resumes: id(1), worktree: worktree(1).path },
  }),
];
const asked = fresh(1, { kind: 'needs_input', questions: [question] });
const startedFresh = eventBuilders['step.started']({
  at,
  ...plan(3),
  session: { id: id(3), agent: 'claude_sub', worktree: worktree(3).path },
  worktree: worktree(3),
});
const textOf = (events: Event[]) =>
  startsAgainOf(batchOf([...asked, ...events, scheduled(3), startedFresh]), plan(3))?.text ?? '';

describe('startsAgainOf after a resumed answered attempt (ADR 0505)', () => {
  it('says the run was continued when claude started the resumed session and the attempt failed', () => {
    const text = textOf([
      ...resumedStart,
      eventBuilders['step.finished']({ at, ...plan(2), outcome: crashed, program: claude }),
    ]);
    assert.match(text, continued);
    assert.doesNotMatch(text, notContinued);
  });

  it('says the run was continued when a limit stopped the resumed attempt', () => {
    const text = textOf([
      ...resumedStart,
      eventBuilders['batch.stuck']({
        at,
        batchId: 'b1',
        reason: { kind: 'deadline_passed', stepId: 'plan', deadlineAt },
        options: ['retry'],
        remindAt: deadlineAt,
      }),
    ]);
    assert.match(text, continued);
  });

  it('says the run could not be continued when the resume found no session and finished with no report of claude', () => {
    const text = textOf([
      ...resumedStart,
      eventBuilders['step.finished']({ at, ...plan(2), outcome: crashed }),
    ]);
    assert.match(text, notContinued);
    assert.doesNotMatch(text, continued);
  });

  it('says the run could not be continued when the resumed attempt was abandoned for no limit', () => {
    const text = textOf([
      ...resumedStart,
      eventBuilders['batch.stuck']({
        at,
        batchId: 'b1',
        reason: { kind: 'stopped', stepId: 'plan', by: 'ada', via: 'terminal' },
        options: ['retry'],
        remindAt: deadlineAt,
      }),
    ]);
    assert.match(text, notContinued);
  });
});
