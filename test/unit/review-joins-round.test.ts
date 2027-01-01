// A review the intake records while a review round brews goes to that round: a
// retry, or an attempt that answers a question, of the round's Cellarman takes on the reviews
// recorded and not acted on, so the fold counts them acted on, its route input and findings name
// them beside the review that sent the round back, a retry that resumes its session reads them as
// an input of its own, and Foedrum's reply names their remarks in the round that judged them.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { findingsRouteOf, joinedRouteOf, routeOf } from '../../src/brewers/attempt-routes.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { RecordedEvent } from '../../src/engine/decide.ts';
import {
  actedOn,
  type Batch,
  fold,
  joinedAfter,
  joinedOfRound,
  joinedUpTo,
} from '../../src/engine/fold.ts';
import { type PullRequestReviewReader, recordReviews } from '../../src/engine/pr-reviews.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { reviewAnswers } from '../../src/engine/review-remarks.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { AskedReview, Event, ScheduleRoute } from '../../src/schemas/events.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import {
  askedReview,
  checksRoute,
  doneWith,
  fileComment,
  lineComment,
  reviewRoute,
  reviewsRead,
} from '../helpers/answered-round.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { claudeModels } from '../helpers/models.ts';
import {
  baseChecked,
  checksFinished,
  firstHead,
  fixPullRequest,
  OPEN,
  openedOnTap,
} from '../helpers/open-pull-request.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { claude, crashed, id } from '../helpers/session-events.ts';

const at = '2026-10-15T12:00:00.000Z';
const deadlineAt = '2026-10-15T13:00:00.000Z';
const elsewhere = 'https://github.com/acme/api/pull/13';

const asked = (number: number, body: string, comments: AskedReview['comments'] = []) => ({
  id: number,
  by: 'dave',
  commit: firstHead,
  body,
  comments,
});
/** Review 95, which arrives while the round brews: a body and one line comment. */
const late = asked(95, 'Rename it.', [
  { id: 503, path: 'src/new.ts', line: 5, body: 'Drop this.' },
]);

const asking: StepOutcome = {
  kind: 'needs_input',
  questions: [
    {
      q: 'Which name?',
      options: ['--json', '--yaml'],
      recommended: '--json',
      whyBlocking: 'Both fit',
    },
  ],
};
const answer = eventBuilders['input.received']({
  batchId: 'b1',
  stepId: 'plan',
  by: 'ada',
  via: 'terminal',
  answers: [{ q: 'Which name?', answer: '--json' }],
});

/** Attempt `n` of `plan`, scheduled as `how` says and started in a session that resumes `resumes`. */
const running = (
  n: number,
  how: { route?: ScheduleRoute; retry?: true; answered?: true } = {},
  resumes?: number,
): Event[] => [
  eventBuilders['step.scheduled']({
    batchId: 'b1',
    stepId: 'plan',
    attempt: n,
    deadlineAt,
    ...how,
  }),
  eventBuilders['step.started']({
    at,
    batchId: 'b1',
    stepId: 'plan',
    attempt: n,
    session: {
      id: id(n),
      agent: 'claude_sub',
      ...(resumes === undefined ? {} : { resumes: id(resumes) }),
      worktree: `work/b1/plan/${n}`,
    },
    worktree: {
      repo: 'acme/api',
      path: `work/b1/plan/${n}`,
      branch: `foedrum/b1/plan/${n}`,
      commit: firstHead,
    },
  }),
];
/** The fields of attempt `n` of `plan` ending with `outcome`, in a claude session. */
const endOf = (n: number, outcome: StepOutcome) => ({
  at,
  batchId: 'b1',
  stepId: 'plan',
  attempt: n,
  outcome,
  claude,
});

/** Review 81 sent the batch back: round 2 runs as attempt 2, and review 95 is recorded while it does. */
const brewing = [...openedOnTap(), reviewsRead(), ...running(2, { route: reviewRoute([81]) })];
/** The round's Cellarman crashed, and attempt 3 retries it, resuming the session of attempt 2. */
const retried = [
  ...brewing,
  reviewsRead([late]),
  eventBuilders['step.finished'](endOf(2, crashed)),
  ...running(3, { retry: true }, 2),
];

const tasteRoute: ScheduleRoute = { from: 'taste', why: 'findings' };
/** A Taster's attempt that asked for changes at src/a.ts line 1: what sends the step back. */
const tasted = (attempt = 1): Event[] => [
  eventBuilders['step.scheduled']({ batchId: 'b1', stepId: 'taste', attempt, deadlineAt }),
  eventBuilders['step.started']({ at, batchId: 'b1', stepId: 'taste', attempt }),
  eventBuilders['step.finished']({
    at,
    batchId: 'b1',
    stepId: 'taste',
    attempt,
    outcome: {
      kind: 'failed',
      retryable: false,
      reason: 'blocked (findings): the Taster asks for changes: Too bitter',
    },
    findings: {
      kept: [
        {
          file: 'src/a.ts',
          line: 1,
          severity: 'minor',
          why: 'Too bitter',
          introduced: true,
        },
      ],
      more: 0,
    },
  }),
];
/** The same Taster's attempt, its finding about the change as a whole, with no file. */
const tastedAsAWhole = (): Event[] =>
  tasted().map((event) =>
    event.type === 'step.finished'
      ? ({
          ...event,
          findings: {
            kept: [{ severity: 'minor', why: 'Too bitter', introduced: true }],
            more: 0,
          },
        } as Event)
      : event,
  );
/**
 * The round's Cellarman answered review 81 with `output`; review 95 was recorded while it brewed;
 * a Taster's findings then sent the step back along the findings route as attempt 3.
 */
const findingsRound = (output: unknown = null): Event[] => [
  ...brewing,
  reviewsRead([late]),
  eventBuilders['step.finished'](endOf(2, { kind: 'succeeded', output: output as null })),
  ...tasted(),
  ...running(3, { route: tasteRoute }),
];

const batchOf = (events: readonly Event[]): Batch => {
  const found = fold([...events]).batches.get('b1');
  assert.ok(found);
  return found;
};
const stepOf = (batch: Batch) => {
  const found = batch.steps.get('plan');
  assert.ok(found);
  return found;
};

describe('a review recorded while a review round brews goes to the round (#1378, ADR 0534)', () => {
  describe('the fold', () => {
    it('keeps on a retry the reviews recorded and not acted on, which count as acted on from then', () => {
      const batch = batchOf(retried);
      assert.deepStrictEqual(stepOf(batch).joined?.get(3), {
        pullRequest: fixPullRequest,
        reviews: [95],
      });
      assert.deepStrictEqual([...actedOn(batch, fixPullRequest)].sort(), [81, 95]);
      // The review is acted on for the pull request it was recorded for alone.
      assert.deepStrictEqual([...actedOn(batch, elsewhere)], []);
    });

    it('keeps them on an attempt that answers a question of the round, too', () => {
      const events = [
        ...brewing,
        reviewsRead([late]),
        eventBuilders['step.finished'](endOf(2, asking)),
        answer,
        ...running(3, { answered: true }, 2),
      ];
      assert.deepStrictEqual(stepOf(batchOf(events)).joined?.get(3)?.reviews, [95]);
    });

    it('keeps none for a retry when every recorded review was acted on already', () => {
      const events = [
        ...brewing,
        eventBuilders['step.finished'](endOf(2, crashed)),
        ...running(3, { retry: true }, 2),
      ];
      assert.equal(stepOf(batchOf(events)).joined, undefined);
    });

    it('keeps none for an attempt that is no retry and answers nothing', () => {
      const events = [
        ...brewing,
        reviewsRead([late]),
        eventBuilders['step.finished'](endOf(2, crashed)),
        ...running(3),
      ];
      assert.equal(stepOf(batchOf(events)).joined, undefined);
    });

    it('keeps none for a review round that is scheduled, whatever the record holds besides its reviews', () => {
      const events = [
        ...openedOnTap(),
        reviewsRead([askedReview, late]),
        ...running(2, { route: reviewRoute([81]) }),
      ];
      assert.equal(stepOf(batchOf(events)).joined, undefined);
    });

    it('keeps none for a retry of a round sent back for its failing checks', () => {
      const events = [
        ...openedOnTap(),
        checksFinished('b1', firstHead),
        ...running(2, { route: checksRoute() }),
        reviewsRead([late]),
        eventBuilders['step.finished'](endOf(2, crashed)),
        ...running(3, { retry: true }, 2),
      ];
      assert.equal(stepOf(batchOf(events)).joined, undefined);
    });

    it('keeps none for a retry of a review round with no record of reviews at all', () => {
      const events = [
        ...openedOnTap(),
        ...running(2, { route: reviewRoute([81]) }),
        eventBuilders['step.finished'](endOf(2, crashed)),
        ...running(3, { retry: true }, 2),
      ];
      assert.equal(stepOf(batchOf(events)).joined, undefined);
    });

    it('keeps none for a retry when the only record of reviews is of another pull request', () => {
      const events = [
        ...openedOnTap(),
        { ...reviewsRead([late]), pullRequest: elsewhere },
        ...running(2, { route: reviewRoute([81]) }),
        eventBuilders['step.finished'](endOf(2, crashed)),
        ...running(3, { retry: true }, 2),
      ];
      assert.equal(stepOf(batchOf(events)).joined, undefined);
    });

    it("reads each round's reviews up to an attempt and of the whole round, not another round's", () => {
      const events = [
        ...retried,
        reviewsRead([asked(97, 'Again.')]),
        eventBuilders['step.finished'](endOf(3, crashed)),
        ...running(4, { retry: true }, 3),
        eventBuilders['step.finished'](endOf(4, { kind: 'succeeded', output: null })),
        // A second round of the same step, sent back for review 99, with its own retry.
        ...running(5, { route: reviewRoute([99]) }),
        reviewsRead([asked(101, 'Once more.')]),
        eventBuilders['step.finished'](endOf(5, crashed)),
        ...running(6, { retry: true }, 5),
      ];
      const step = stepOf(batchOf(events));
      assert.deepStrictEqual(joinedUpTo(step, 3), [95]);
      assert.deepStrictEqual(joinedUpTo(step, 4), [95, 97]);
      assert.deepStrictEqual(joinedOfRound(step, 2), [95, 97]);
      assert.deepStrictEqual(joinedUpTo(step, 6), [101]);
      assert.deepStrictEqual(joinedOfRound(step, 5), [101]);
    });

    it('keeps on a findings round of a review round the reviews recorded and not acted on', () => {
      const batch = batchOf(findingsRound());
      assert.deepStrictEqual(stepOf(batch).joined?.get(3), {
        pullRequest: fixPullRequest,
        reviews: [95],
      });
      assert.deepStrictEqual([...actedOn(batch, fixPullRequest)].sort(), [81, 95]);
    });

    it('keeps on a retry of that findings round the reviews recorded since, with its start joined', () => {
      const events = [
        ...findingsRound(),
        reviewsRead([asked(97, 'Again.')]),
        eventBuilders['step.finished'](endOf(3, crashed)),
        ...running(4, { retry: true }, 3),
      ];
      const step = stepOf(batchOf(events));
      assert.deepStrictEqual(step.joined?.get(4)?.reviews, [97]);
      assert.deepStrictEqual(joinedUpTo(step, 4), [95, 97]);
      assert.deepStrictEqual(joinedOfRound(step, 3), [95, 97]);
    });

    it('keeps none for a findings round that follows a round sent back for its checks', () => {
      const events = [
        ...brewing,
        eventBuilders['step.finished'](endOf(2, { kind: 'succeeded', output: null })),
        // The review round pushed, and its checks failed: the nearest round is the checks round.
        ...running(3, { route: checksRoute() }),
        reviewsRead([late]),
        eventBuilders['step.finished'](endOf(3, { kind: 'succeeded', output: null })),
        ...tasted(),
        ...running(4, { route: tasteRoute }),
      ];
      assert.equal(stepOf(batchOf(events)).joined, undefined);
    });

    it('keeps none for a findings round no round sent back from the pull request came before', () => {
      const events = [
        ...openedOnTap(),
        reviewsRead([late]),
        ...tasted(),
        ...running(2, { route: tasteRoute }),
      ];
      assert.equal(stepOf(batchOf(events)).joined, undefined);
    });

    it("keeps none for a findings round of a step the review round was not sent back to, and leaves them to that step's own", () => {
      const gauge: Event[] = [
        eventBuilders['step.scheduled']({
          batchId: 'b1',
          stepId: 'gauge',
          attempt: 1,
          deadlineAt,
          route: tasteRoute,
        }),
        eventBuilders['step.started']({ at, batchId: 'b1', stepId: 'gauge', attempt: 1 }),
        eventBuilders['step.finished']({
          at,
          batchId: 'b1',
          stepId: 'gauge',
          attempt: 1,
          outcome: { kind: 'succeeded', output: null },
          program: claude,
        }),
      ];
      const events = [
        ...brewing,
        reviewsRead([late]),
        eventBuilders['step.finished'](endOf(2, { kind: 'succeeded', output: null })),
        ...gauge,
        ...running(3, { route: tasteRoute }),
      ];
      const batch = batchOf(events);
      assert.equal(batch.steps.get('gauge')?.joined, undefined);
      assert.deepStrictEqual(stepOf(batch).joined?.get(3)?.reviews, [95]);
    });

    it('keeps none for a findings round after a recipe choice ran the change again, whatever round came before', () => {
      const events = [
        ...brewing,
        reviewsRead([late]),
        eventBuilders['step.finished'](endOf(2, { kind: 'succeeded', output: null })),
        recipeChosenBy.label({ batchId: 'b1', recipe: 'ale', reason: 'label', source: 'label' }),
        ...tasted(),
        ...running(3, { route: tasteRoute }),
      ];
      assert.equal(stepOf(batchOf(events)).joined, undefined);
    });

    it('reads the reviews the findings rounds after a round took on, up to its next round', () => {
      const events = [
        ...findingsRound(),
        eventBuilders['step.finished'](endOf(3, { kind: 'succeeded', output: null })),
        ...running(4, { route: reviewRoute([99]) }),
        reviewsRead([late, asked(97, 'Again.')]),
        eventBuilders['step.finished'](endOf(4, { kind: 'succeeded', output: null })),
        ...tasted(2),
        ...running(5, { route: tasteRoute }),
      ];
      const batch = batchOf(events);
      const place = (attempt: number) =>
        batch.path?.findIndex((each) => each.stepId === 'plan' && each.attempt === attempt) ?? -1;
      // After attempt 2, attempt 3 joined review 95, and the next round, attempt 4, ends the reading
      // before attempt 5's review 97, which the reading after attempt 4 has.
      assert.deepStrictEqual(joinedAfter(batch, place(2)), [95]);
      assert.deepStrictEqual(joinedAfter(batch, place(4)), [97]);
    });

    it('reads no review after a place of a batch that has no path yet', () => {
      const ordered = batchOf(openedOnTap().slice(0, 1));
      assert.equal(ordered.path, undefined);
      assert.deepStrictEqual(joinedAfter(ordered, -1), []);
    });
  });

  describe('the attempt plans', () => {
    const loaded = loadRecipes({
      recipes: [
        {
          path: 'recipes/ale.jsonc',
          text: recipeText(
            'ale',
            [brewerStep('plan', 'brewmaster'), { action: 'openPullRequest' }],
            { testFirst: false },
          ),
        },
      ],
      brewers: [{ path: 'brewers/brewmaster.md', text: brewerText('brewmaster') }],
    });
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    const plans = (
      events: readonly Event[],
      shaped: (state: ReturnType<typeof fold>) => ReturnType<typeof fold> = (state) => state,
    ) =>
      createAttemptPlans({
        state: () => shaped(fold([...events])),
        brewers: loaded.brewers,
        models: claudeModels({ standard: 'claude-sonnet-5-5' }),
        repoTools: () => [],
        clone: (repo) => repo,
        sandbox: false,
        workRoot: '/root',
        env: { base: {}, forced: {} },
        platform: 'linux',
        orderText: async () => 'Add a --json flag.',
        orderComments: async () => [],
        files: { read: () => ({ kind: 'text', text: '' }), makeFolder: () => undefined },
        random: () => Buffer.alloc(32),
      });
    const planned = (events: readonly Event[], attempt: number) =>
      plans(events).plan({
        ref: { batchId: 'b1', stepId: 'plan', attempt },
        limits: { outDoc: { file: 'brew.md', schema: OutDocFrontmatter } },
      });
    const route = /name="route">\n([\s\S]*?)<\/untrusted-input-/;
    const stepRef = (attempt: number) => ({ batchId: 'b1', stepId: 'plan', attempt });

    it('gives a retry that resumes its session the review it took on as an input of its own', async () => {
      const { prompt } = await planned(retried, 3);
      const text = route.exec(prompt)?.[1] ?? '';
      assert.match(text, /got more changes asked for in its reviews while this round ran:/);
      assert.match(text, /- Review 95 by dave on c{40}:\n {4}Rename it\./);
      assert.match(text, /- dave on src\/new\.ts line 5:\n {4}Drop this\./);
      // The session read the review that sent the round back: it is not given again.
      assert.doesNotMatch(prompt, /Review 81|Name the flag\./);
    });

    it('gives the attempt after a backup whose session claude never opened the review that one took on', async () => {
      const events = [
        ...retried,
        reviewsRead([late, asked(97, 'Again.')]),
        eventBuilders['step.finished']({
          at,
          ...stepRef(3),
          outcome: { kind: 'failed', retryable: false, reason: 'the key was refused' },
          refusedKey: true,
          movedOn: true,
        }),
        ...running(4, { retry: true }, 2),
      ];
      const { prompt } = await planned(events, 4);
      const text = route.exec(prompt)?.[1] ?? '';
      assert.equal(text.match(/- Review 95 by dave/g)?.length, 1);
      assert.match(text, /- dave on src\/new\.ts line 5:\n {4}Drop this\./);
      // Its own, taken on since.
      assert.equal(text.match(/- Review 97 by dave/g)?.length, 1);
      assert.doesNotMatch(prompt, /Review 81/);
    });

    it('gives an attempt that answers a question and resumes its session the review as well', async () => {
      const events = [
        ...brewing,
        reviewsRead([late]),
        eventBuilders['step.finished'](endOf(2, asking)),
        answer,
        ...running(3, { answered: true }, 2),
      ];
      const { prompt } = await planned(events, 3);
      assert.match(route.exec(prompt)?.[1] ?? '', /- Review 95 by dave on c{40}:/);
      assert.match(prompt, /--json/);
    });

    it('gives a retry that took no review on no review input', async () => {
      const events = [
        ...brewing,
        eventBuilders['step.finished'](endOf(2, crashed)),
        ...running(3, { retry: true }, 2),
      ];
      const { prompt } = await planned(events, 3);
      assert.doesNotMatch(prompt, /got more changes asked for|Review 95|Rename it\./);
    });

    it('reads a retry on a fresh session the route input with both reviews, once each', async () => {
      const events = [
        ...brewing,
        reviewsRead([late]),
        eventBuilders['step.finished'](endOf(2, crashed)),
        ...running(3, { retry: true }),
      ];
      const { prompt } = await planned(events, 3);
      const text = route.exec(prompt)?.[1] ?? '';
      assert.match(text, /got changes asked for in its reviews:/);
      assert.equal(text.match(/- Review 81 by ada/g)?.length, 1);
      assert.equal(text.match(/- Review 95 by dave/g)?.length, 1);
    });

    it('gives a findings round of the round the review it took on as an input of its own, once', async () => {
      const { prompt } = await planned(findingsRound(), 3);
      assert.match(prompt, /got more changes asked for in its reviews while this round ran:/);
      assert.equal(prompt.match(/- Review 95 by dave on c{40}:\n {4}Rename it\./g)?.length, 1);
      assert.match(prompt, /- dave on src\/new\.ts line 5:\n {4}Drop this\./);
      assert.doesNotMatch(prompt, /Review 81/);
    });

    it('gives a retry of that findings round on a fresh session the reviews of the whole round', async () => {
      const events = [
        ...findingsRound(),
        reviewsRead([late, asked(97, 'Again.')]),
        eventBuilders['step.finished'](endOf(3, crashed)),
        ...running(4, { retry: true }),
      ];
      const { prompt } = await planned(events, 4);
      assert.equal(prompt.match(/- Review 95 by dave/g)?.length, 1);
      assert.equal(prompt.match(/- Review 97 by dave/g)?.length, 1);
    });

    it('gives a retry of that findings round that resumes its session the review recorded since', async () => {
      const events = [
        ...findingsRound(),
        reviewsRead([late, asked(97, 'Again.')]),
        eventBuilders['step.finished'](endOf(3, crashed)),
        ...running(4, { retry: true }, 3),
      ];
      const { prompt } = await planned(events, 4);
      assert.match(prompt, /- Review 97 by dave on c{40}:\n {4}Again\./);
      // The session read review 95 as the findings round began.
      assert.doesNotMatch(prompt, /Review 95|Rename it\./);
    });

    it('gives a retry that took none on no review input, though an attempt of its round did', async () => {
      const events = [
        ...findingsRound(),
        eventBuilders['step.finished'](endOf(3, crashed)),
        ...running(4, { retry: true }, 3),
      ];
      const { prompt } = await planned(events, 4);
      assert.doesNotMatch(prompt, /got more changes asked for|Review 95|Rename it\./);
    });

    it('plans no route, review input or findings for a step the batch does not have', () => {
      const batch = batchOf(retried);
      const ref = { batchId: 'b1', stepId: 'missing', attempt: 3 };
      assert.equal(
        findingsRouteOf(batch, ref, () => undefined),
        undefined,
      );
      assert.equal(
        routeOf(batch, ref, () => undefined),
        undefined,
      );
      assert.equal(joinedRouteOf(batch, ref), undefined);
    });

    it("asks the retry to judge the remarks of the review it took on, after those of the round's own", () => {
      const limits = (attempt: number) =>
        plans(retried).limits({ batchId: 'b1', stepId: 'plan', attempt });
      const own = [{}, { file: 'src/cli.ts', line: 12 }, { file: 'src/old.ts' }];
      assert.deepStrictEqual(limits(2).findingsRoute, { from: 'open-pull-request', findings: own });
      assert.deepStrictEqual(limits(3).findingsRoute, {
        from: 'open-pull-request',
        findings: [...own, {}, { file: 'src/new.ts', line: 5 }],
      });
    });

    it("asks the findings round to judge the remarks of the review it took on, after the Taster's", () => {
      assert.deepStrictEqual(plans(findingsRound()).limits(stepRef(3)).findingsRoute, {
        from: 'taste',
        findings: [{ file: 'src/a.ts', line: 1 }, {}, { file: 'src/new.ts', line: 5 }],
      });
    });

    it('asks for the remarks of no review of a record that holds none of the pull request', () => {
      const bare = plans(findingsRound(), (state) => {
        const { reviewsKept: _kept, ...unkept } = batchOf(findingsRound());
        return { ...state, batches: new Map(state.batches).set('b1', unkept) };
      });
      assert.deepStrictEqual(bare.limits(stepRef(3)).findingsRoute, {
        from: 'taste',
        findings: [{ file: 'src/a.ts', line: 1 }],
      });
    });

    it('asks for none when the record left comments of the review it took on out', () => {
      const events = findingsRound().map((event) =>
        event.type === 'pull_request.reviews_read' && event.reviews[0]?.id === 95
          ? { ...event, reviews: [{ ...late, more: 3 }] }
          : event,
      );
      assert.equal(plans(events).limits(stepRef(3)).findingsRoute, undefined);
    });
  });

  describe('the intake', () => {
    it('reads no review of a batch that is gone from the log when its turn comes', async () => {
      const store = openSqliteEventStore(':memory:');
      try {
        store.withTransaction((tx) => {
          for (const event of openedOnTap()) tx.append(event);
        });
        const log = createCommandLog({
          store,
          recipes: fakeRecipes({
            ale: fakeRecipe({
              steps: ['plan', OPEN],
              actions: { [OPEN]: 'openPullRequest' },
              routes: { [OPEN]: { pull_request: 'plan' } },
              pullRequests: [],
            }),
          }),
        });
        const calls: string[] = [];
        const reader: PullRequestReviewReader = {
          reviews: async (url) => {
            calls.push(url);
            return [];
          },
          comments: async () => ({ comments: [] }),
        };
        const pass = (from: CommandLog) =>
          recordReviews(
            {
              log: from,
              reader,
              clock: () => new Date(at),
              users: ['dave'],
              self: 'foedrum-bot',
              failed: (what) => assert.fail(what),
            },
            new AbortController().signal,
          );
        await pass(log);
        assert.deepStrictEqual(calls, [fixPullRequest]);
        // The pass lists the batch, and the next read of the log no longer has it.
        let reads = 0;
        await pass({ ...log, state: () => (reads++ === 0 ? log.state() : fold([])) });
        assert.deepStrictEqual(calls, [fixPullRequest]);
      } finally {
        store.close();
      }
    });
  });

  describe('admission', () => {
    it('refuses the record of the pull request of a batch Stuck with it open, which a brewing batch admits', () => {
      const store = openSqliteEventStore(':memory:');
      try {
        const stuck = eventBuilders['batch.stuck']({
          at,
          batchId: 'b1',
          reason: {
            kind: 'needs_input',
            stepId: 'plan',
            questions: [
              {
                q: 'Which name?',
                options: ['--json', '--yaml'],
                recommended: '--json',
                whyBlocking: 'Both fit',
              },
            ],
          },
          options: ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'],
          remindAt: deadlineAt,
        });
        store.withTransaction((tx) => {
          for (const event of [...openedOnTap(), stuck]) tx.append(event);
        });
        const log = createCommandLog({
          store,
          recipes: fakeRecipes({
            ale: fakeRecipe({
              steps: ['plan', OPEN],
              actions: { [OPEN]: 'openPullRequest' },
              routes: { [OPEN]: { pull_request: 'plan' } },
              pullRequests: [],
            }),
          }),
        });
        assert.equal(log.state().batches.get('b1')?.lane.kind, 'stuck');
        const decision = log.issue(
          {
            kind: 'record',
            event: eventBuilders['pull_request.reviews_read']({
              batchId: 'b1',
              pullRequest: fixPullRequest,
              reviews: [late],
            }),
          },
          new Date(at),
        );
        assert.equal(decision.kind, 'refused');
        assert.match(decision.kind === 'refused' ? decision.reason : '', /no open pull request/);
      } finally {
        store.close();
      }
    });

    it('admits only the reviews of the pull request a brewing batch opened, not its checks', () => {
      const store = openSqliteEventStore(':memory:');
      try {
        store.withTransaction((tx) => {
          for (const event of brewing) tx.append(event);
        });
        const log = createCommandLog({
          store,
          recipes: fakeRecipes({
            ale: fakeRecipe({
              steps: ['plan', OPEN],
              actions: { [OPEN]: 'openPullRequest' },
              routes: { [OPEN]: { pull_request: 'plan' } },
              pullRequests: [],
            }),
          }),
        });
        assert.equal(log.state().batches.get('b1')?.lane.kind, 'brewing');
        // The helpers build events of the kinds a record command takes, typed as any event.
        const record = (event: Event) =>
          log.issue({ kind: 'record', event: event as RecordedEvent }, new Date(at));
        for (const checks of [baseChecked('b1', firstHead), checksFinished('b1', firstHead)]) {
          const decision = record(checks);
          assert.equal(decision.kind, 'refused', checks.type);
          assert.match(decision.kind === 'refused' ? decision.reason : '', /no open pull request/);
        }
        assert.equal(record(reviewsRead([late])).kind, 'accepted');
      } finally {
        store.close();
      }
    });
  });

  describe("Foedrum's reply", () => {
    it("names the remarks of the review the round's retry took on, with those of the review that sent it back", () => {
      const events = [
        ...retried,
        eventBuilders['step.finished'](
          endOf(3, { kind: 'succeeded', output: doneWith([]) as null }),
        ),
      ];
      const [judged] = reviewAnswers(batchOf(events));
      assert.deepStrictEqual(
        judged?.reviews.map(({ id: number }) => number),
        [askedReview.id, 95],
      );
      assert.deepStrictEqual(
        judged?.remarks.map(({ remark }) => remark.review),
        [81, 81, 81, 95, 95],
      );
    });

    it("names the remarks of the review a findings round took on, at the round's answer, as that round gave it", () => {
      const answered = doneWith([{ disposition: 'fixed', file: 'src/new.ts', line: 5 }]);
      const events = [
        ...findingsRound(doneWith([])),
        eventBuilders['step.finished'](endOf(3, { kind: 'succeeded', output: answered as null })),
      ];
      const [judged] = reviewAnswers(batchOf(events));
      assert.deepStrictEqual(
        judged?.reviews.map(({ id: number }) => number),
        [81, 95],
      );
      const taken = judged?.remarks.filter(({ remark }) => remark.review === 95);
      assert.deepStrictEqual(
        taken?.map(({ remark, disposition }) => [remark.file, disposition?.disposition]),
        [
          [undefined, undefined],
          ['src/new.ts', 'fixed'],
        ],
      );
    });

    it("gives the body of the review a findings round took on the round's answer at no file, not the answer of the round that sent it back", () => {
      const sentBack = doneWith([{ disposition: 'dismissed', why: 'Not a defect' }]);
      const answered = doneWith([{ disposition: 'fixed' }]);
      const events = [
        ...findingsRound(sentBack),
        eventBuilders['step.finished'](endOf(3, { kind: 'succeeded', output: answered as null })),
      ];
      const [judged] = reviewAnswers(batchOf(events));
      assert.deepStrictEqual(
        judged?.remarks.map(({ remark, disposition }) => [
          remark.review,
          remark.file,
          disposition?.disposition,
        ]),
        [
          [81, undefined, 'dismissed'],
          [81, lineComment.path, undefined],
          [81, fileComment.path, undefined],
          [95, undefined, 'fixed'],
          [95, 'src/new.ts', undefined],
        ],
      );
    });

    it("gives the body of the review a findings round took on its own answer, not the one a Taster's finding about the change as a whole took", () => {
      const sentBack = doneWith([{ disposition: 'dismissed', why: 'Not a defect' }]);
      // The findings round's findings: the Taster's, with no file, then review 95's body, then its comment.
      const answered = doneWith([
        { disposition: 'pre-existing', why: 'Was there before' },
        { disposition: 'fixed' },
      ]);
      const events = [
        ...brewing,
        reviewsRead([late]),
        eventBuilders['step.finished'](endOf(2, { kind: 'succeeded', output: sentBack as null })),
        ...tastedAsAWhole(),
        ...running(3, { route: tasteRoute }),
        eventBuilders['step.finished'](endOf(3, { kind: 'succeeded', output: answered as null })),
      ];
      const [judged] = reviewAnswers(batchOf(events));
      assert.deepStrictEqual(
        judged?.remarks
          .filter(({ remark }) => remark.file === undefined)
          .map(({ remark, disposition }) => [remark.review, disposition?.disposition]),
        [
          [81, 'dismissed'],
          [95, 'fixed'],
        ],
      );
    });

    it("keeps the review round's second answer at no file from the body of the review a findings round took on", () => {
      const sentBack = doneWith([
        { disposition: 'dismissed', why: 'Not a defect' },
        { disposition: 'pre-existing', why: 'Was there before' },
      ]);
      const events = [
        ...findingsRound(sentBack),
        eventBuilders['step.finished'](
          endOf(3, { kind: 'succeeded', output: doneWith([{ disposition: 'fixed' }]) as null }),
        ),
      ];
      const [judged] = reviewAnswers(batchOf(events));
      assert.deepStrictEqual(
        judged?.remarks
          .filter(({ remark }) => remark.file === undefined)
          .map(({ remark, disposition }) => [remark.review, disposition?.disposition]),
        [
          [81, 'dismissed'],
          [95, 'fixed'],
        ],
      );
    });

    it('answers no remark of a review the record no longer holds, whatever the findings round gave at no file', () => {
      const events = [
        ...findingsRound(doneWith([])),
        eventBuilders['step.finished'](
          endOf(3, { kind: 'succeeded', output: doneWith([{ disposition: 'fixed' }]) as null }),
        ),
      ];
      const { reviewsKept: _kept, ...unkept } = batchOf(events);
      const [judged] = reviewAnswers(unkept);
      assert.deepStrictEqual(judged?.remarks, []);
    });
  });
});
