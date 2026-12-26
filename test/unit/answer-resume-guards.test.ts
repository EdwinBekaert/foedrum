// What keeps an answer's resumption and its starts-again line to the attempts they are for:
// the walk of an answered attempt past attempts never started, the retries of an answered attempt,
// and an interactive step. Plain events through resumeOf and startsAgainOf, and an interactive
// step through runBrew.

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { startsAgainOf } from '../../src/brewers/attempt-notes.ts';
import { runBrew } from '../../src/cli/brew.ts';
import { serveSetup } from '../../src/cli/serve-config.ts';
import { resumeOf } from '../../src/engine/session-resume.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import { brewFixture, request, t0 } from '../helpers/brew-fixture.ts';
import { testGuidance } from '../helpers/brewery-files.ts';
import { eventBuilders } from '../helpers/events.ts';
import { behave, question } from '../helpers/fake-brewer-runner.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { brewer, local, serveInputs } from '../helpers/serve-brewery.ts';
import {
  batchOf,
  claude,
  crashed,
  deadlineAt,
  id,
  plan,
  worktree,
} from '../helpers/session-events.ts';

const asked: StepOutcome = { kind: 'needs_input', questions: [question] };

/** Attempt `n` of plan, scheduled as `mark` says and never started. */
const scheduled = (n: number, mark: { retry: true } | { answered: true }) =>
  eventBuilders['step.scheduled']({ ...plan(n), deadlineAt, ...mark });
/** Attempt `n` of plan, started in a worktree of its own with session `id(n)`. */
const started = (n: number, interactive = false) =>
  eventBuilders['step.started']({
    at: '2026-10-15T12:00:00.000Z',
    ...plan(n),
    session: { id: id(n), agent: 'claude_sub', worktree: worktree(n).path },
    worktree: worktree(n),
    ...(interactive ? { interactiveSince: '2026-10-15T12:00:00.000Z' } : {}),
  });
/** Attempt `n` of plan that ran to `outcome`, scheduled as `mark` says, if it is no first. */
const ran = (n: number, outcome: StepOutcome, mark?: { retry: true } | { answered: true }) => [
  mark === undefined
    ? eventBuilders['step.scheduled']({ ...plan(n), deadlineAt })
    : scheduled(n, mark),
  started(n),
  eventBuilders['step.finished']({
    at: '2026-10-15T12:00:00.000Z',
    ...plan(n),
    outcome,
    program: claude,
  }),
];
/** Answered attempt `n` of plan, which resumed the session of attempt `of` and ended as `outcome`. */
const resumedAnswer = (n: number, of: number, outcome: StepOutcome): Event[] => [
  scheduled(n, { answered: true }),
  eventBuilders['step.started']({
    at: '2026-10-15T12:00:00.000Z',
    ...plan(n),
    session: {
      id: id(of),
      agent: 'claude_sub',
      resumes: id(of),
      worktree: worktree(of).path,
    },
  }),
  eventBuilders['step.finished']({
    at: '2026-10-15T12:00:00.000Z',
    ...plan(n),
    outcome,
    program: claude,
  }),
];
const answered = { answered: true } as const;
const retry = { retry: true } as const;

describe('resumeOf for an answered attempt after attempts never started (ADR 0486)', () => {
  it('goes back past every attempt never started, not only the one right before it', () => {
    const events = [
      ...ran(1, asked),
      scheduled(2, answered),
      scheduled(3, answered),
      scheduled(4, answered),
    ];
    assert.deepStrictEqual(resumeOf(batchOf(events), plan(4)), {
      kind: 'resume',
      session: id(1),
      from: plan(1),
      worktree: worktree(1),
    });
  });
});

describe('startsAgainOf (ADR 0486)', () => {
  const again = /starts again from the task tree's commit/;

  it('tells an answered attempt that it starts again', () => {
    const events = [...ran(1, asked), scheduled(2, answered), started(2)];
    assert.match(startsAgainOf(batchOf(events), plan(2))?.text ?? '', again);
  });

  it('tells a retry of an answered attempt, and a retry of that retry, that they start again', () => {
    const events = [
      ...ran(1, asked),
      ...ran(2, crashed, answered),
      ...ran(3, crashed, retry),
      scheduled(4, retry),
      started(4),
    ];
    const batch = batchOf(events);
    assert.match(startsAgainOf(batch, plan(3))?.text ?? '', again);
    assert.match(startsAgainOf(batch, plan(4))?.text ?? '', again);
  });

  describe('the line of each path', () => {
    const notContinued = /could not be continued/;

    it('says the run that asked could not be continued, to an answered attempt that started fresh: regression test', () => {
      const events = [...ran(1, asked), scheduled(2, answered), started(2)];
      assert.match(startsAgainOf(batchOf(events), plan(2))?.text ?? '', notContinued);
    });

    it('says the run that asked could not be continued, to a fresh retry of an answered attempt that started fresh and failed: regression test', () => {
      const events = [
        ...ran(1, asked),
        ...ran(2, crashed, answered),
        scheduled(3, retry),
        started(3),
      ];
      assert.match(startsAgainOf(batchOf(events), plan(3))?.text ?? '', notContinued);
    });

    it('does not say the run that asked could not be continued, to a fresh retry of an answered attempt that resumed it and failed', () => {
      const events = [
        ...ran(1, asked),
        ...resumedAnswer(2, 1, crashed),
        scheduled(3, retry),
        started(3),
      ];
      const text = startsAgainOf(batchOf(events), plan(3))?.text ?? '';
      assert.match(text, again);
      assert.doesNotMatch(text, notContinued);
    });

    it('gives a fresh retry of a resumed answered attempt a line of its own, not that of a retry of a fresh one', () => {
      const afterFresh = [...ran(1, asked), ...ran(2, crashed, answered), scheduled(3, retry)];
      const afterResumed = [...ran(1, asked), ...resumedAnswer(2, 1, crashed), scheduled(3, retry)];
      const text = (events: Event[]) =>
        startsAgainOf(batchOf([...events, started(3)]), plan(3))?.text;
      assert.ok(text(afterResumed) !== undefined);
      assert.notEqual(text(afterResumed), text(afterFresh));
    });
  });

  it('tells a retry of an attempt no answer scheduled nothing', () => {
    const events = [...ran(1, crashed), ...ran(2, crashed, retry), scheduled(3, retry), started(3)];
    const batch = batchOf(events);
    assert.equal(startsAgainOf(batch, plan(2)), undefined);
    assert.equal(startsAgainOf(batch, plan(3)), undefined);
  });

  it('tells an answered attempt of an interactive step nothing: its session opens anew (ADR 0222)', () => {
    const events = [...ran(1, asked), scheduled(2, answered), started(2, true)];
    assert.equal(startsAgainOf(batchOf(events), plan(2)), undefined);
  });

  it('tells an answered attempt that was never started nothing', () => {
    const events = [...ran(1, asked), scheduled(2, answered)];
    assert.equal(startsAgainOf(batchOf(events), plan(2)), undefined);
  });
});

describe('runBrew: an answered interactive step (ADR 0486, ADR 0222)', () => {
  const f = brewFixture();
  const { log, shell } = f;
  const lauter = JSON.stringify({
    name: 'lauter',
    type: 'brew',
    description: 'Refines an order with a person, then opens its pull request.',
    guidance: testGuidance,
    steps: [
      brewerStep('refine', 'steward', {
        model: 'light',
        effort: 'small',
        interactive: true,
        prompt: 'Refine it with me.',
      }),
      { action: 'openPullRequest' },
    ],
    testFirst: false,
  });
  const steward = brewer
    .replace('"cellarman"', '"steward"')
    .replace('"maxAttempts": 1', '"maxAttempts": 3');

  beforeEach(() => {
    const inputs = serveInputs({
      files: { ...serveInputs().files, local: local({ workRoot: f.dir.path }) },
    });
    const { brewery } = inputs.files;
    const result = serveSetup({
      ...inputs,
      files: {
        ...inputs.files,
        brewery: {
          ...brewery,
          recipes: [...brewery.recipes, { path: 'recipes/lauter.jsonc', text: lauter }],
          brewers: [...brewery.brewers, { path: 'brewers/steward.md', text: steward }],
        },
      },
    });
    f.setup = result.kind === 'ready' ? result.setup : assert.fail(JSON.stringify(result));
    f.api = fakeGitHubApi({
      login: 'ann',
      issues: {
        'acme/brewery': [
          {
            number: 12,
            labels: ['recipe:lauter'],
            author: 'ann',
            title: 'Lauter',
            body: 'Plan it.',
          },
        ],
      },
    });
  });

  it('opens the answered attempt fresh, with no fallback to say it could not resume', async () => {
    assert.equal(await runBrew(f.setup, shell(behave.needInput()), request), 4);
    const answers = [{ q: question.q, answer: 'sqlite' }];
    log().issue({ kind: 'answer', batchId: '12-1', by: 'ann', via: 'terminal', answers }, t0);
    const again = shell(behave.succeed('Refined'), { lock: () => fakeLock('ann') });
    assert.equal(await runBrew(f.setup, again, request), 0, String(f.lines));
    const second = f.store
      .eventsAfter(0)
      .flatMap(({ event }) =>
        event.type === 'step.started' && event.stepId === 'refine' && event.attempt === 2
          ? [event]
          : [],
      );
    assert.equal(second.length, 1);
    assert.equal(second[0]?.session?.resumes, undefined);
    assert.equal(second[0]?.session?.fallback, undefined);
    assert.ok(second[0]?.worktree !== undefined, 'a fresh session gets a worktree of its own');
  });
});
