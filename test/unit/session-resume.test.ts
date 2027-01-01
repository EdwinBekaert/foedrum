// Which session a retry resumes, from plain events: the one of the attempt before it,
// when claude started it and an attempt of it has a worktree; otherwise none, or fresh and why.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { retryInputOf } from '../../src/brewers/attempt-retries.ts';
import { ranIn } from '../../src/engine/ran-in.ts';
import { afterAnswer, afterOverrun, resumeOf } from '../../src/engine/session-resume.ts';
import { expiredLeaseReason, lostReason } from '../../src/engine/supervisor.ts';
import { Event } from '../../src/schemas/events.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import { guardRefusedOutcome } from '../helpers/commit-round-events.ts';
import { attemptSessionEvent, eventBuilders } from '../helpers/events.ts';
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
    const answered = eventBuilders['step.scheduled']({ ...plan(2), deadlineAt, answered: true });
    assert.deepStrictEqual(resumeOf(batchOf([...fresh(1, asked), answered]), plan(2)), {
      kind: 'resume',
      session: id(1),
      from: plan(1),
      worktree: worktree(1),
    });
  });

  describe('after a move to a backup whose session claude never opened', () => {
    /** Attempt 2, scheduled by `second`, whose key was refused as it resumed the first session. */
    const refused = (second: Event): Event[] => [
      second,
      eventBuilders['step.started']({
        ...plan(2),
        session: { id: id(1), agent: 'api', worktree: worktree(1).path, resumes: id(1) },
      }),
      eventBuilders['step.finished']({
        ...plan(2),
        outcome: { kind: 'failed', retryable: false, reason: 'the key was refused' },
        refusedKey: true,
        movedOn: true,
      }),
    ];
    const first = {
      kind: 'resume',
      session: id(1),
      from: plan(1),
      worktree: worktree(1),
    } as const;

    it('resumes the session that run was to resume, and is told why the run before it failed', () => {
      const batch = batchOf([...fresh(1), ...refused(scheduled(2)), scheduled(3)]);

      assert.deepStrictEqual(resumeOf(batch, plan(3)), first);
      assert.match(retryInputOf(batch, plan(3))?.text ?? '', /crashed/);
    });

    it('resumes the session that asked, still as the attempt that gets the answers', () => {
      const asked: StepOutcome = {
        kind: 'needs_input',
        questions: [{ q: 'Which flag?', options: ['a', 'b'], recommended: 'a', whyBlocking: 'x' }],
      };
      const answered = eventBuilders['step.scheduled']({ ...plan(2), deadlineAt, answered: true });
      const batch = batchOf([...fresh(1, asked), ...refused(answered), scheduled(3)]);

      assert.deepStrictEqual(resumeOf(batch, plan(3)), first);
      assert.equal(afterAnswer(batch, plan(3)), true);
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
      eventBuilders['step.scheduled']({ ...plan(1), deadlineAt }),
      eventBuilders['step.started']({ ...plan(1), worktree: worktree(1) }),
      eventBuilders['step.finished']({ ...plan(1), outcome: crashed }),
      scheduled(2),
    ];
    assert.equal(resumeOf(batchOf(noSession), plan(2)), undefined);
  });

  it('starts fresh after an attempt that Stuck abandoned for a reason that is no limit: its process may still run', () => {
    const abandoned: Event[] = [
      fresh(1)[0] as Event,
      fresh(1)[1] as Event,
      eventBuilders['batch.stuck']({
        batchId: 'b1',
        reason: { kind: 'stopped', stepId: 'plan', by: 'ada', via: 'terminal' },
        options: ['retry'],
        remindAt: deadlineAt,
      }),
      scheduled(2),
    ];
    assert.deepStrictEqual(resumeOf(batchOf(abandoned), plan(2)), {
      kind: 'fresh',
      why: 'plan#1 has no session claude started',
    });
  });

  // An attempt scheduled and never started (abandoned when its batch got Stuck) ran no session:
  // an answer's attempt looks past it to the attempt that asked, and a retry does not.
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
    const events = [
      ...fresh(1, asked),
      eventBuilders['step.scheduled']({ ...plan(2), deadlineAt, answered: true }),
      eventBuilders['step.scheduled']({ ...plan(3), deadlineAt, answered: true }),
    ];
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

  // A limit never throws the work done away. The attempt
  // the supervisor stopped at its deadline or for a hung process ran a session in a worktree, and
  // the retry continues it, whatever the brewer's retryMode.
  describe('after an attempt that a limit stopped (ADR 0457)', () => {
    const limitStop = (reason: Extract<Event, { type: 'batch.stuck' }>['reason']): Event[] => [
      fresh(1)[0] as Event,
      fresh(1)[1] as Event,
      eventBuilders['batch.stuck']({
        batchId: 'b1',
        reason,
        options: ['retry'],
        remindAt: deadlineAt,
      }),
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
      eventBuilders['step.scheduled']({ ...plan(1), deadlineAt }),
      started,
      eventBuilders['batch.stuck']({
        batchId: 'b1',
        reason: { kind: 'deadline_passed', stepId: 'plan', deadlineAt },
        options: ['retry'],
        remindAt: deadlineAt,
      }),
      scheduled(2),
    ];

    it('has nothing to resume when the stopped attempt had no session', () => {
      const events = stopWith(eventBuilders['step.started']({ ...plan(1), worktree: worktree(1) }));
      assert.equal(resumeOf(batchOf(events), plan(2)), undefined);
    });

    it('starts fresh when no attempt of the stopped attempt’s session has a worktree', () => {
      const events = stopWith(
        eventBuilders['step.started']({
          ...plan(1),
          session: { id: id(1), agent: 'claude_sub', resumes: id(1), worktree: 'w' },
        }),
      );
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
        eventBuilders['batch.stuck']({
          batchId: 'b1',
          reason: { kind: 'deadline_passed', stepId: 'plan', deadlineAt },
          options: ['retry'],
          remindAt: deadlineAt,
        }),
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
  // schedules continues the session.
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
        const { program: _report, ...bare } = event;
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
        eventBuilders['step.scheduled']({ ...plan(2), deadlineAt, retry: true }),
        eventBuilders['step.started']({
          ...plan(2),
          session: { id: id(1), agent: 'claude_sub', resumes: id(1), worktree: worktree(1).path },
        }),
        eventBuilders['step.finished']({ ...plan(2), outcome: stopped }),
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
        eventBuilders['step.scheduled']({ ...plan(1), deadlineAt }),
        eventBuilders['step.started']({
          ...plan(1),
          session: { id: id(1), agent: 'claude_sub', resumes: id(1), worktree: 'w' },
        }),
        eventBuilders['step.finished']({ ...plan(1), outcome: stopped }),
        scheduled(2),
      ];
      assert.deepStrictEqual(resumeOf(batchOf(events), plan(2)), {
        kind: 'fresh',
        why: `no attempt of session ${id(1)} has a worktree`,
      });
    });

    it('has nothing to resume when the attempt ran no session, as a check step (regression test)', () => {
      const events: Event[] = [
        eventBuilders['step.scheduled']({ ...plan(1), deadlineAt }),
        eventBuilders['step.started'](plan(1)),
        eventBuilders['step.finished']({ ...plan(1), outcome: stopped }),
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

  // An agent that picks its own id has none on its start: an event records it once it is known,
  // and a run cut off after that is continued as claude's is.
  describe('after a cut-off attempt whose session id an event gave after its start', () => {
    const late = [
      eventBuilders['step.scheduled']({ ...plan(1), deadlineAt }),
      eventBuilders['step.started']({
        ...plan(1),
        session: { agent: 'other_sub', worktree: worktree(1).path } as unknown as {
          id: string;
          agent: string;
          worktree: string;
        },
        worktree: worktree(1),
      }),
      attemptSessionEvent({ ...plan(1), sessionId: 'other-7' }),
    ];
    const limit = (reason: Parameters<(typeof eventBuilders)['batch.stuck']>[0]) =>
      eventBuilders['batch.stuck']({
        ...reason,
        batchId: 'b1',
        options: ['retry'],
        remindAt: deadlineAt,
      });
    const cutOffBy: [string, Event][] = [
      [
        'a stopped driver',
        eventBuilders['step.finished']({
          ...plan(1),
          outcome: {
            kind: 'failed',
            retryable: true,
            reason: lostReason(expiredLeaseReason('cellar', new Date('2026-10-15T12:30:00.000Z'))),
          },
        }),
      ],
      ['a deadline', limit({ reason: { kind: 'deadline_passed', stepId: 'plan', deadlineAt } })],
      [
        'a hung process',
        limit({
          reason: {
            kind: 'stalled',
            stepId: 'plan',
            lastProgressAt: '2026-10-15T11:00:00.000Z',
            turnsWithoutProgress: 0,
          },
        }),
      ],
    ];
    for (const [what, cut] of cutOffBy) {
      it(`resumes that session after ${what}`, () => {
        assert.ok(Event.safeParse(late.at(-1)).success, 'the log takes no attempt.session event');
        assert.deepStrictEqual(resumeOf(batchOf([...late, cut, scheduled(2)]), plan(2)), {
          kind: 'resume',
          session: 'other-7',
          from: plan(1),
          worktree: worktree(1),
        });
      });
    }
  });

  // A batch Stuck on a divergence after its step succeeded (the recipe file changed), then
  // retried: that session's branch holds the task tree.
  it('starts fresh after an attempt that succeeded: its branch holds the task tree', () => {
    const done: StepOutcome = { kind: 'succeeded', output: null };
    assert.deepStrictEqual(resumeOf(batchOf([...fresh(1, done), scheduled(2)]), plan(2)), {
      kind: 'fresh',
      why: 'plan#1 succeeded, and its branch holds the task tree',
    });
  });

  // A refused attempt's commits are dropped, and the Gauger's round after it adds a commit the
  // refused session's worktree starts before: the retry starts on the task tree instead.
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
      eventBuilders['step.scheduled']({ ...plan(1), deadlineAt }),
      eventBuilders['step.started']({
        ...plan(1),
        session: { id: id(1), agent: 'claude_sub', resumes: id(1), worktree: 'w' },
      }),
      eventBuilders['step.finished']({ ...plan(1), outcome: crashed, program: claude }),
      scheduled(2),
    ];
    assert.deepStrictEqual(resumeOf(batchOf(resumedOnly), plan(2)), {
      kind: 'fresh',
      why: `no attempt of session ${id(1)} has a worktree`,
    });
  });

  // An interactive step's session is the engineer's own claude: no init reaches the engine, so the
  // attempt has no claude report. A session that exited normally and left an out doc its schema
  // refuses (or none) still ran, and its retry goes on in it (#1977).
  describe('after an interactive attempt whose session left an out doc that was refused (#1977)', () => {
    /** Attempt `n` of an interactive step: a session in a worktree of its own, ended with `outcome`, no claude report. */
    const ended = (n: number, outcome: StepOutcome, recorded = true): Event[] => [
      scheduled(n, n > 1),
      eventBuilders['step.started']({
        ...plan(n),
        ...(recorded
          ? { session: { id: id(n), agent: 'claude_sub', worktree: worktree(n).path } }
          : {}),
        worktree: worktree(n),
      }),
      eventBuilders['step.finished']({ ...plan(n), outcome }),
    ];
    const refusedBecause = (reason: string): StepOutcome => ({
      kind: 'failed',
      retryable: true,
      reason,
    });
    const refusals = [
      ['is missing', 'the out doc plan.md is missing'],
      [
        'is invalid',
        'the out doc plan.md is invalid: Unrecognized key: alternatives at subOrders[0]',
      ],
    ] as const;

    for (const [what, reason] of refusals) {
      it(`resumes the session of the attempt before, in its worktree, when its out doc ${what}`, () => {
        const batch = batchOf([...ended(1, refusedBecause(reason)), scheduled(2)]);
        assert.deepStrictEqual(resumeOf(batch, plan(2)), {
          kind: 'resume',
          session: id(1),
          from: plan(1),
          worktree: worktree(1),
        });
      });
    }

    it('resumes the same session again when the attempt that continued it was refused too, in the worktree that made it', () => {
      // plan#2 continued plan#1's session, so it has no worktree of its own.
      const again: Event[] = [
        scheduled(2),
        eventBuilders['step.started']({
          ...plan(2),
          session: { id: id(1), agent: 'claude_sub', resumes: id(1), worktree: worktree(1).path },
        }),
        eventBuilders['step.finished']({ ...plan(2), outcome: refusedBecause(refusals[1][1]) }),
        scheduled(3),
      ];
      const batch = batchOf([...ended(1, refusedBecause(refusals[0][1])), ...again]);
      assert.deepStrictEqual(resumeOf(batch, plan(3)), {
        kind: 'resume',
        session: id(1),
        from: plan(1),
        worktree: worktree(1),
      });
    });

    it('has nothing to resume when the refused attempt recorded no session: regression test', () => {
      const batch = batchOf([...ended(1, refusedBecause(refusals[0][1]), false), scheduled(2)]);
      assert.equal(resumeOf(batch, plan(2)), undefined);
    });

    // Every other ending of an interactive attempt has no claude report either, and its retry is
    // fresh: nothing says its session ran and left the work.
    const others = [
      'the brewer could not start: claude was not found on PATH',
      'the brewer process exited with code 3',
      'the brewer process was killed by SIGSEGV',
      'the brewer failed: The migration does not apply',
      // The words of a refusal, quoted in the middle of another reason, are no refusal.
      'crashed while reading: the out doc plan.md is missing',
    ];
    for (const reason of others) {
      it(`starts fresh after an attempt that ended "${reason}", which has no session claude started: regression test`, () => {
        const batch = batchOf([...ended(1, refusedBecause(reason)), scheduled(2)]);
        assert.deepStrictEqual(resumeOf(batch, plan(2)), {
          kind: 'fresh',
          why: 'plan#1 has no session claude started',
        });
      });
    }
  });
});

describe('ranIn', () => {
  it("gives an attempt its own worktree, and a resumed one the worktree of its session's maker", () => {
    // plan#1 ran a session of its own; plan#2 started fresh; plan#3 resumes plan#2's session.
    const batch = batchOf([
      ...fresh(1),
      ...fresh(2),
      scheduled(3),
      eventBuilders['step.started']({
        ...plan(3),
        session: { id: id(2), agent: 'claude_sub', resumes: id(2), worktree: 'w' },
      }),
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
