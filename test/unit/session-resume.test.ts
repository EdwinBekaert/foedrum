// Which session a retry resumes (ADR 0117), from plain events: the one of the attempt before it,
// when claude started it and an attempt of it has a worktree; otherwise none, or fresh and why.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { afterOverrun, ranIn, resumeOf } from '../../src/engine/session-resume.ts';
import { expiredLeaseReason, lostReason } from '../../src/engine/supervisor.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import { guardRefusedOutcome } from '../helpers/commit-round-events.ts';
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

describe('resumeOf', () => {
  it('resumes the session of the attempt before a retry, in the worktree that made it', () => {
    assert.deepStrictEqual(resumeOf(batchOf([...fresh(1), scheduled(2)]), plan(2)), {
      kind: 'resume',
      session: id(1),
      from: plan(1),
      worktree: worktree(1),
    });
  });

  it('resumes the session of the attempt whose questions a human answered (#327, ADR 0118)', () => {
    const asked: StepOutcome = {
      kind: 'needs_input',
      questions: [
        {
          q: 'Which flag?',
          options: ['--json', '--yaml'],
          recommended: '--json',
          whyBlocking: 'x',
        },
      ],
    };
    const answered: Event = { type: 'step.scheduled', ...plan(2), deadlineAt, answered: true };
    assert.deepStrictEqual(resumeOf(batchOf([...fresh(1, asked), answered]), plan(2)), {
      kind: 'resume',
      session: id(1),
      from: plan(1),
      worktree: worktree(1),
    });
  });

  it('has nothing to resume for an attempt that is no retry, or a first attempt', () => {
    assert.equal(resumeOf(batchOf([...fresh(1), scheduled(2, false)]), plan(2)), undefined);
    assert.equal(resumeOf(batchOf([scheduled(1, false)]), plan(1)), undefined);
  });

  it('has nothing to resume for an unmarked attempt after one that asked, as a rewind schedules (ADR 0118)', () => {
    const asked: StepOutcome = {
      kind: 'needs_input',
      questions: [
        {
          q: 'Which flag?',
          options: ['--json', '--yaml'],
          recommended: '--json',
          whyBlocking: 'x',
        },
      ],
    };
    assert.equal(resumeOf(batchOf([...fresh(1, asked), scheduled(2, false)]), plan(2)), undefined);
  });

  it('has nothing to resume when the attempt before it ran no session, as a check step', () => {
    const noSession: Event[] = [
      { type: 'step.scheduled', ...plan(1), deadlineAt },
      { type: 'step.started', at: '2026-10-15T12:00:00.000Z', ...plan(1), worktree: worktree(1) },
      { type: 'step.finished', at: '2026-10-15T12:00:00.000Z', ...plan(1), outcome: crashed },
      scheduled(2),
    ];
    assert.equal(resumeOf(batchOf(noSession), plan(2)), undefined);
  });

  it('starts fresh after an attempt that Stuck abandoned for a reason that is no limit: its process may still run', () => {
    const abandoned: Event[] = [
      fresh(1)[0] as Event,
      fresh(1)[1] as Event,
      {
        type: 'batch.stuck',
        at: '2026-10-15T12:00:00.000Z',
        batchId: 'b1',
        reason: { kind: 'stopped', stepId: 'plan', by: 'ada', via: 'terminal' },
        options: ['retry'],
        remindAt: deadlineAt,
      },
      scheduled(2),
    ];
    assert.deepStrictEqual(resumeOf(batchOf(abandoned), plan(2)), {
      kind: 'fresh',
      why: 'plan#1 has no session claude started',
    });
  });

  // An attempt scheduled and never started (abandoned when its batch got Stuck) ran no session:
  // an answer's attempt looks past it to the attempt that asked (ADR 0118, ADR 0486), and a
  // retry does not (ADR 0117).
  it('resumes the session of the attempt that asked, for an answered attempt that follows an attempt never started (ADR 0486)', () => {
    const asked: StepOutcome = {
      kind: 'needs_input',
      questions: [
        {
          q: 'Which flag?',
          options: ['--json', '--yaml'],
          recommended: '--json',
          whyBlocking: 'x',
        },
      ],
    };
    const answered = (n: number): Event => ({
      type: 'step.scheduled',
      ...plan(n),
      deadlineAt,
      answered: true,
    });
    const events = [...fresh(1, asked), answered(2), answered(3)];
    assert.deepStrictEqual(resumeOf(batchOf(events), plan(3)), {
      kind: 'resume',
      session: id(1),
      from: plan(1),
      worktree: worktree(1),
    });
  });

  it('has nothing to resume for a retry that follows an attempt never started, though an attempt before it ran a session: regression test (ADR 0117)', () => {
    const events = [...fresh(1), scheduled(2), scheduled(3)];
    assert.equal(resumeOf(batchOf(events), plan(3)), undefined);
  });

  // ADR 0457 amends ADR 0027 and ADR 0175: a limit never throws the work done away. The attempt
  // the supervisor stopped at its deadline or for a hung process ran a session in a worktree, and
  // the retry continues it, whatever the brewer's retryMode.
  describe('after an attempt that a limit stopped (ADR 0457)', () => {
    const limitStop = (reason: Extract<Event, { type: 'batch.stuck' }>['reason']): Event[] => [
      fresh(1)[0] as Event,
      fresh(1)[1] as Event,
      {
        type: 'batch.stuck',
        at: '2026-10-15T12:00:00.000Z',
        batchId: 'b1',
        reason,
        options: ['retry'],
        remindAt: deadlineAt,
      },
      scheduled(2),
    ];
    const resumed = {
      kind: 'resume',
      session: id(1),
      from: plan(1),
      worktree: worktree(1),
    };

    it('resumes the session of an attempt that ran past its deadline', () => {
      const events = limitStop({ kind: 'deadline_passed', stepId: 'plan', deadlineAt });
      assert.deepStrictEqual(resumeOf(batchOf(events), plan(2)), resumed);
    });

    it('resumes the session of an attempt that was stalled', () => {
      const events = limitStop({
        kind: 'stalled',
        stepId: 'plan',
        lastProgressAt: '2026-10-15T11:00:00.000Z',
        turnsWithoutProgress: 0,
      });
      assert.deepStrictEqual(resumeOf(batchOf(events), plan(2)), resumed);
    });

    // What the events of a stopped attempt show: Stuck abandoned it, so its end is never recorded and
    // no claude report with it. A session the attempt never set up has nothing to continue, and one
    // with no worktree anywhere has no folder to continue in: the retry starts fresh, never by resume.
    const stopWith = (started: Event): Event[] => [
      { type: 'step.scheduled', ...plan(1), deadlineAt },
      started,
      {
        type: 'batch.stuck',
        at: '2026-10-15T12:00:00.000Z',
        batchId: 'b1',
        reason: { kind: 'deadline_passed', stepId: 'plan', deadlineAt },
        options: ['retry'],
        remindAt: deadlineAt,
      },
      scheduled(2),
    ];

    it('has nothing to resume when the stopped attempt had no session', () => {
      const events = stopWith({
        type: 'step.started',
        at: '2026-10-15T12:00:00.000Z',
        ...plan(1),
        worktree: worktree(1),
      });
      assert.equal(resumeOf(batchOf(events), plan(2)), undefined);
    });

    it('starts fresh when no attempt of the stopped attempt’s session has a worktree', () => {
      const events = stopWith({
        type: 'step.started',
        at: '2026-10-15T12:00:00.000Z',
        ...plan(1),
        session: { id: id(1), resumes: id(1), worktree: 'w' },
      });
      assert.deepStrictEqual(resumeOf(batchOf(events), plan(2)), {
        kind: 'fresh',
        why: `no attempt of session ${id(1)} has a worktree`,
      });
    });

    it('resumes the session of the attempt that was stopped, not that of an earlier attempt', () => {
      const events: Event[] = [
        ...fresh(1),
        fresh(2)[0] as Event,
        fresh(2)[1] as Event,
        {
          type: 'batch.stuck',
          at: '2026-10-15T12:00:00.000Z',
          batchId: 'b1',
          reason: { kind: 'deadline_passed', stepId: 'plan', deadlineAt },
          options: ['retry'],
          remindAt: deadlineAt,
        },
        scheduled(3),
      ];
      assert.deepStrictEqual(resumeOf(batchOf(events), plan(3)), {
        kind: 'resume',
        session: id(2),
        from: plan(2),
        worktree: worktree(2),
      });
    });
  });

  // The attempt a stopped driver left (its lease ran out with its owner gone) ran a session in a
  // worktree, as a limit stop's did, and its end carries no claude report: the retry the next serve
  // schedules continues the session (#1372).
  describe('after an attempt whose driver stopped (#1372)', () => {
    const lostFor = (reason: string): StepOutcome => ({
      kind: 'failed',
      retryable: true,
      reason: lostReason(reason),
    });
    const stopped = lostFor(expiredLeaseReason('cellar', new Date('2026-10-15T12:30:00.000Z')));
    /** Attempt `n` as `fresh` runs it, but ended by its lost lease: no claude report. */
    const cutOff = (n: number, outcome: StepOutcome = stopped): Event[] =>
      fresh(n, outcome, n > 1).map((event) => {
        if (event.type !== 'step.finished') return event;
        const { claude: _report, ...bare } = event;
        return bare;
      });

    it('resumes the session of the attempt, in the worktree that made it', () => {
      assert.deepStrictEqual(resumeOf(batchOf([...cutOff(1), scheduled(2)]), plan(2)), {
        kind: 'resume',
        session: id(1),
        from: plan(1),
        worktree: worktree(1),
      });
    });

    it('resumes the session again after a second restart, in the worktree its first attempt made', () => {
      const resumed: Event[] = [
        { type: 'step.scheduled', ...plan(2), deadlineAt, retry: true },
        {
          type: 'step.started',
          at: '2026-10-15T12:00:00.000Z',
          ...plan(2),
          session: { id: id(1), resumes: id(1), worktree: worktree(1).path },
        },
        { type: 'step.finished', at: '2026-10-15T12:00:00.000Z', ...plan(2), outcome: stopped },
      ];
      const events = [...cutOff(1), ...resumed, scheduled(3)];
      assert.deepStrictEqual(resumeOf(batchOf(events), plan(3)), {
        kind: 'resume',
        session: id(1),
        from: plan(1),
        worktree: worktree(1),
      });
    });

    it('starts fresh, saying why, when no attempt of its session has a worktree', () => {
      const events: Event[] = [
        { type: 'step.scheduled', ...plan(1), deadlineAt },
        {
          type: 'step.started',
          at: '2026-10-15T12:00:00.000Z',
          ...plan(1),
          session: { id: id(1), resumes: id(1), worktree: 'w' },
        },
        { type: 'step.finished', at: '2026-10-15T12:00:00.000Z', ...plan(1), outcome: stopped },
        scheduled(2),
      ];
      assert.deepStrictEqual(resumeOf(batchOf(events), plan(2)), {
        kind: 'fresh',
        why: `no attempt of session ${id(1)} has a worktree`,
      });
    });

    it('has nothing to resume when the attempt ran no session, as a check step (regression test)', () => {
      const events: Event[] = [
        { type: 'step.scheduled', ...plan(1), deadlineAt },
        { type: 'step.started', at: '2026-10-15T12:00:00.000Z', ...plan(1) },
        { type: 'step.finished', at: '2026-10-15T12:00:00.000Z', ...plan(1), outcome: stopped },
        scheduled(2),
      ];
      assert.equal(resumeOf(batchOf(events), plan(2)), undefined);
    });

    it('starts fresh after an attempt lost for another reason: its process may still run (regression test)', () => {
      const events = [...cutOff(1, lostFor('the worktree of the attempt is gone')), scheduled(2)];
      assert.deepStrictEqual(resumeOf(batchOf(events), plan(2)), {
        kind: 'fresh',
        why: 'plan#1 has no session claude started',
      });
    });
  });

  // A batch Stuck on a divergence after its step succeeded (the recipe file changed), then
  // retried: that session's branch holds the task tree (review of #371).
  it('starts fresh after an attempt that succeeded: its branch holds the task tree', () => {
    const done: StepOutcome = { kind: 'succeeded', output: null };
    assert.deepStrictEqual(resumeOf(batchOf([...fresh(1, done), scheduled(2)]), plan(2)), {
      kind: 'fresh',
      why: 'plan#1 succeeded, and its branch holds the task tree',
    });
  });

  // A refused attempt's commits are dropped, and the Gauger's round after it adds a commit the
  // refused session's worktree starts before: the retry starts on the task tree instead (#1420).
  describe('after an attempt the tests guard refused (#1420)', () => {
    it('starts fresh, naming the attempt and the guard, instead of resuming its session', () => {
      const resumption = resumeOf(
        batchOf([...fresh(1, guardRefusedOutcome), scheduled(2)]),
        plan(2),
      );
      assert.ok(resumption?.kind === 'fresh', JSON.stringify(resumption));
      assert.match(resumption.why, /plan#1/);
      assert.match(resumption.why, /guard/);
    });

    it('still resumes the session after a failure that only quotes the guard mid-reason: regression test', () => {
      const quoted: StepOutcome = {
        kind: 'failed',
        retryable: true,
        reason: `crashed while reading ${guardRefusedOutcome.reason}`,
      };
      assert.deepStrictEqual(resumeOf(batchOf([...fresh(1, quoted), scheduled(2)]), plan(2)), {
        kind: 'resume',
        session: id(1),
        from: plan(1),
        worktree: worktree(1),
      });
    });
  });

  it('starts fresh when no attempt of the session it would resume has a worktree', () => {
    const resumedOnly: Event[] = [
      { type: 'step.scheduled', ...plan(1), deadlineAt },
      {
        type: 'step.started',
        at: '2026-10-15T12:00:00.000Z',
        ...plan(1),
        session: { id: id(1), resumes: id(1), worktree: 'w' },
      },
      {
        type: 'step.finished',
        at: '2026-10-15T12:00:00.000Z',
        ...plan(1),
        outcome: crashed,
        claude,
      },
      scheduled(2),
    ];
    assert.deepStrictEqual(resumeOf(batchOf(resumedOnly), plan(2)), {
      kind: 'fresh',
      why: `no attempt of session ${id(1)} has a worktree`,
    });
  });
});

describe('ranIn', () => {
  it("gives an attempt its own worktree, and a resumed one the worktree of its session's maker", () => {
    // plan#1 ran a session of its own; plan#2 started fresh; plan#3 resumes plan#2's session.
    const batch = batchOf([
      ...fresh(1),
      ...fresh(2),
      scheduled(3),
      {
        type: 'step.started',
        at: '2026-10-15T12:00:00.000Z',
        ...plan(3),
        session: { id: id(2), resumes: id(2), worktree: 'w' },
      },
    ]);
    const step = batch.steps.get('plan');
    assert.ok(step !== undefined);
    const of = (n: number) => {
      const attempt = step.attempts.get(n);
      assert.ok(attempt !== undefined);
      return ranIn(step, attempt);
    };
    assert.deepStrictEqual(of(1), { attempt: 1, worktree: worktree(1) });
    assert.deepStrictEqual(of(3), { attempt: 2, worktree: worktree(2) });
  });
});

describe('afterOverrun (ADR 0175)', () => {
  const overran: StepOutcome = {
    kind: 'failed',
    retryable: true,
    reason: 'budget exceeded: 81 turns, maxTurns is 80',
    overran: 'turns',
  };

  it('says whether the attempt before ran out of its turns, by the mark on its outcome', () => {
    const batch = batchOf([...fresh(1, overran), scheduled(2)]);
    assert.equal(afterOverrun(batch, plan(2)), true);
    assert.equal(afterOverrun(batch, plan(1)), false, 'a first attempt has none before it');
  });

  it('says no after any other ending, and for an attempt the batch does not have', () => {
    const unmarked: StepOutcome = { ...crashed, reason: 'budget exceeded: 81 turns' };
    for (const outcome of [crashed, unmarked]) {
      assert.equal(afterOverrun(batchOf([...fresh(1, outcome), scheduled(2)]), plan(2)), false);
    }
    const batch = batchOf([...fresh(1, overran), scheduled(2)]);
    assert.equal(afterOverrun(batch, { ...plan(2), stepId: 'brew' }), false);
  });
});
