// What the retry of an attempt that could not reach GitHub resumes and is told: what the first
// attempt that could not would have, since none of them ran. Plain events and fake files, and no
// process starts. Design: docs/design/engine/drivers.md.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { answersOf } from '../../src/brewers/attempt-notes.ts';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { retryInputOf } from '../../src/brewers/attempt-retries.ts';
import { UNRESUMED_REASON } from '../../src/engine/brewer-runner.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import {
  afterAnswer,
  afterDriverStop,
  afterLimitStop,
  afterOverrun,
  afterRefusedOutDoc,
  followsResumedAnswer,
  resumeOf,
  startsAs,
  unresumedAfterDriverStop,
} from '../../src/engine/session-resume.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import { expiredLeaseReason, lostReason } from '../../src/engine/supervisor.ts';
import type { Event } from '../../src/schemas/events.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { unreachableOutcome } from '../helpers/failed-attempt.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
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

const failedFor = (reason: string): StepOutcome => ({ kind: 'failed', retryable: true, reason });
/** The end of an attempt whose agent could not resume its session, as its outcome marks it. */
const lost = (reason: string): StepOutcome => {
  const marked = { ...failedFor(reason), lostSession: true };
  return marked;
};
/** Attempt `n` as the driver ends one whose brewer never ran: it could not reach GitHub. */
const couldNot = (n: number): Event[] => [
  eventBuilders['step.started']({ ...plan(n) }),
  eventBuilders['step.finished']({ ...plan(n), outcome: unreachableOutcome() }),
];
const stoppedDriver = failedFor(
  lostReason(expiredLeaseReason('cellar', new Date('2026-10-15T12:30:00.000Z'))),
);

describe('the retry of attempts that could not reach GitHub (#2131)', () => {
  /** Attempt 1 as `first` has it, two tries after it that could not reach GitHub, then attempt 4. */
  const after = (first: Event[]) =>
    batchOf([...first, scheduled(2), ...couldNot(2), scheduled(3), ...couldNot(3), scheduled(4)]);
  const resumed = { kind: 'resume', session: id(1), from: plan(1), worktree: worktree(1) };

  it('resumes the session of the overrun the first of them would have resumed', () => {
    const batch = after(fresh(1, { ...crashed, overran: 'turns' }));
    assert.equal(startsAs(batch.steps.get('plan'), 4), 2);
    assert.equal(afterOverrun(batch, plan(4)), true);
    assert.deepStrictEqual(resumeOf(batch, plan(4)), resumed);
  });

  it('is the answered attempt the first of them was', () => {
    const asked: StepOutcome = {
      kind: 'needs_input',
      questions: [{ q: 'Which?', options: ['a', 'b'], recommended: 'a', whyBlocking: 'x' }],
    };
    const batch = batchOf([
      ...fresh(1, asked),
      eventBuilders['step.scheduled']({ ...plan(2), deadlineAt, answered: true }),
      ...couldNot(2),
      scheduled(3),
    ]);
    assert.equal(afterAnswer(batch, plan(3)), true);
    assert.deepStrictEqual(resumeOf(batch, plan(3)), resumed);
  });

  it('follows a limit stop, as the first of them did', () => {
    const [first, started] = fresh(1) as [Event, Event];
    const batch = after([
      first,
      started,
      eventBuilders['batch.stuck']({
        batchId: 'b1',
        reason: { kind: 'deadline_passed', stepId: 'plan', deadlineAt },
        options: ['retry'],
        remindAt: deadlineAt,
      }),
    ]);
    assert.equal(afterLimitStop(batch, plan(4)), true);
  });

  it('follows a stopped driver, as the first of them did', () => {
    assert.equal(afterDriverStop(after(fresh(1, stoppedDriver)), plan(4)), true);
  });

  it('follows a refused out doc, as the first of them did', () => {
    const refused = failedFor('the out doc plan.md is missing');
    assert.equal(afterRefusedOutDoc(after(fresh(1, refused)), plan(4)), true);
  });

  it('spends nothing when its session cannot resume after the stop before them', () => {
    const batch = batchOf([
      ...fresh(1, stoppedDriver),
      scheduled(2),
      ...couldNot(2),
      scheduled(3),
      eventBuilders['step.started']({ ...plan(3) }),
      eventBuilders['step.finished']({ ...plan(3), outcome: lost(UNRESUMED_REASON) }),
    ]);
    const step = batch.steps.get('plan');
    const third = step?.attempts.get(3);
    assert.ok(step !== undefined && third?.phase === 'finished');
    assert.equal(unresumedAfterDriverStop(step, third), true);
  });

  it('knows a lost session by the mark on its outcome, not by the start of its reason', () => {
    const spent = (outcome: StepOutcome): boolean => {
      const batch = batchOf([
        ...fresh(1, stoppedDriver),
        scheduled(2),
        eventBuilders['step.started']({ ...plan(2) }),
        eventBuilders['step.finished']({ ...plan(2), outcome }),
      ]);
      const step = batch.steps.get('plan');
      const second = step?.attempts.get(2);
      assert.ok(step !== undefined && second?.phase === 'finished');
      return unresumedAfterDriverStop(step, second);
    };
    assert.equal(spent(lost('the session is gone')), true);
    assert.equal(spent(failedFor(UNRESUMED_REASON)), false);
  });

  it('is told why the attempt before them failed, not that they could not reach GitHub', () => {
    const batch = after(fresh(1));
    assert.equal(
      retryInputOf(batch, plan(4))?.text,
      'The attempt before this one, plan#1, failed: crashed',
    );
  });

  it('looks no further than an attempt that was no retry', () => {
    const batch = batchOf([scheduled(1, false), ...couldNot(1), scheduled(2)]);
    assert.equal(startsAs(batch.steps.get('plan'), 2), 1);
    assert.equal(resumeOf(batch, plan(2)), undefined);
    assert.equal(retryInputOf(batch, plan(2)), undefined);
  });
});

describe('a fresh retry after the answered attempt could not reach GitHub (#2131)', () => {
  it('follows an answered run that was continued by the try in its place', () => {
    const asked: StepOutcome = {
      kind: 'needs_input',
      questions: [{ q: 'Which?', options: ['a', 'b'], recommended: 'a', whyBlocking: 'x' }],
    };
    const batch = batchOf([
      ...fresh(1, asked),
      eventBuilders['step.scheduled']({ ...plan(2), deadlineAt, answered: true }),
      ...couldNot(2),
      scheduled(3),
      eventBuilders['step.started']({
        ...plan(3),
        session: { id: id(1), resumes: id(1), agent: 'claude_sub', worktree: worktree(1).path },
      }),
      eventBuilders['step.finished']({ ...plan(3), outcome: crashed, program: claude }),
      scheduled(4),
    ]);

    assert.equal(followsResumedAnswer(batch, plan(4)), true);
  });

  it('follows no answered run when a resumed retry was led to by no answer', () => {
    const batch = batchOf([
      ...fresh(1),
      scheduled(2),
      eventBuilders['step.started']({
        ...plan(2),
        session: { id: id(1), resumes: id(1), agent: 'claude_sub', worktree: worktree(1).path },
      }),
      eventBuilders['step.finished']({ ...plan(2), outcome: crashed, program: claude }),
    ]);

    assert.equal(followsResumedAnswer(batch, plan(2)), false);
  });
});

describe('the status comment after many tries that could not reach GitHub (#2131)', () => {
  it('lists the first of them alone, then the try that runs', () => {
    const batch = batchOf([
      scheduled(1, false),
      ...couldNot(1),
      scheduled(2),
      ...couldNot(2),
      scheduled(3),
      ...couldNot(3),
      scheduled(4),
      eventBuilders['step.started']({ ...plan(4) }),
    ]);
    assert.deepStrictEqual(renderStatus(batch).match(/plan #\d+/g), ['plan #1', 'plan #4']);
  });
});

describe('the plan of a retry after a try that could not reach GitHub (#2131)', () => {
  const workRoot = join('/root');
  const tree = join('/work', 'brew-1');
  const sessionId = '0f8fad5b-d9cb-469f-a165-70867728950e';
  const ref = (attempt: number) => ({ batchId: '12-1', stepId: 'brew', attempt });
  const at = '2026-10-15T12:00:00.000Z';
  const session = { id: sessionId, agent: 'claude_sub' as const, worktree: tree };
  const resuming = { ...session, resumes: sessionId };

  /** Brew attempt 1 of batch 12-1, started in a session of its own and ended as `outcome`. */
  const firstRun = (outcome: StepOutcome): Event[] => [
    eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
    recipeChosenBy.label({ batchId: '12-1', recipe: 'pale', reason: 'label', source: 'label' }),
    eventBuilders['step.scheduled']({ ...ref(1), deadlineAt }),
    eventBuilders['step.started']({
      at,
      ...ref(1),
      session,
      worktree: {
        repo: 'acme/api',
        path: tree,
        branch: 'foedrum/12-1/brew/1',
        commit: 'c'.repeat(40),
      },
    }),
    eventBuilders['step.finished']({ at, ...ref(1), outcome }),
  ];

  /** Attempt 2, as `marks` scheduled it, cannot reach GitHub; attempt 3 retries it. */
  const retriedTry = (marks: { retry?: true; answered?: true }): Event[] => [
    eventBuilders['step.scheduled']({ ...ref(2), deadlineAt, ...marks }),
    eventBuilders['step.started']({ at, ...ref(2) }),
    eventBuilders['step.finished']({ at, ...ref(2), outcome: unreachableOutcome() }),
    eventBuilders['step.scheduled']({ ...ref(3), deadlineAt, retry: true }),
    eventBuilders['step.started']({ at, ...ref(3), session: resuming }),
  ];

  /** The plan of attempt 3, over `events`. */
  const planThird = async (events: Event[]) => {
    const loaded = loadRecipes({
      recipes: [
        {
          path: 'recipes/pale.jsonc',
          text: recipeText('pale', [brewerStep('brew', 'brewmaster')]),
        },
      ],
      brewers: [
        {
          path: 'brewers/brewmaster.md',
          text: brewerText('brewmaster', {
            output: { doc: 'brew.md', schema: 'outDoc' },
            tools: { allow: ['Read', 'Write'] },
            maxTurns: 30,
            inputs: [{ name: 'order', from: 'order' }],
          }),
        },
      ],
    });
    assert.ok(loaded.valid);
    const plans = createAttemptPlans({
      state: () => fold(events),
      brewers: loaded.brewers,
      models: claudeModels({ standard: 'claude-sonnet-5-5' }),
      repoTools: () => [],
      clone: (repo) => join('/clones', repo),
      sandbox: false,
      workRoot,
      env: { base: { PATH: '/usr/bin' }, forced: {} },
      platform: 'linux',
      orderText: async () => 'Add a --json flag.',
      orderComments: async () => [],
      files: { read: () => ({ kind: 'text', text: '# Guide' }), makeFolder: () => {} },
      random: () => Buffer.alloc(32, 1),
    });
    const limits = { outDoc: { file: 'brew.md', schema: OutDocFrontmatter } };
    return plans.plan({ ref: ref(3), limits });
  };

  it('names the copy of the out doc the cut-off run left, from before the try', async () => {
    const made = await planThird([...firstRun(stoppedDriver), ...retriedTry({ retry: true })]);

    assert.equal(made.outDocFrom, join(workRoot, 'attempt-settings', '12-1', 'brew', '1.out.md'));
  });

  it('gives the resumed session the answers the unreachable attempt was scheduled with', async () => {
    const question = { options: ['a', 'b'], recommended: 'a', whyBlocking: 'x' };
    const made = await planThird([
      ...firstRun({ kind: 'needs_input', questions: [{ q: 'Which flag?', ...question }] }),
      eventBuilders['input.received']({
        batchId: '12-1',
        stepId: 'brew',
        by: 'ada',
        via: 'terminal',
        answers: [{ q: 'Which flag?', answer: '--yaml' }],
      }),
      ...retriedTry({ answered: true }),
    ]);

    assert.match(made.prompt, /Q: Which flag\?\nA: --yaml/);
  });
});

describe('the answers of another step than the Innkeeper after a mash override (#2131)', () => {
  it('are still given', () => {
    const batch = batchOf([
      scheduled(1, false),
      eventBuilders['input.received']({
        batchId: 'b1',
        stepId: 'plan',
        by: 'ada',
        via: 'terminal',
        answers: [{ q: 'Which?', answer: 'a' }],
      }),
      recipeChosenBy.human({
        batchId: 'b1',
        by: 'ada',
        via: 'terminal',
        recipe: 'mash-in',
        reason: 'the engineer ran foedrum mash --override',
      }),
    ]);
    assert.equal(answersOf(batch, 'plan')?.text, 'Q: Which?\nA: a');
  });
});
