// A review the intake records while a review round brews goes to that round (#1378, ADR 0534): a
// retry, or an attempt that answers a question, of the round's Cellarman takes on the reviews
// recorded and not acted on, so the fold counts them acted on, its route input and findings name
// them beside the review that sent the round back, a retry that resumes its session reads them as
// an input of its own, and Foedrum's reply names their remarks in the round that judged them.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { joinedRouteOf, routeOf } from '../../src/brewers/attempt-plan.ts';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import { actedOn, type Batch, fold, joinedOfRound, joinedUpTo } from '../../src/engine/fold.ts';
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
  reviewRoute,
  reviewsRead,
} from '../helpers/answered-round.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { claudeModels } from '../helpers/models.ts';
import {
  checksFinished,
  firstHead,
  fixPullRequest,
  OPEN,
  openedOnTap,
} from '../helpers/open-pull-request.ts';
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
const late = asked(95, 'Rename it.', [{ path: 'src/new.ts', line: 5, body: 'Drop this.' }]);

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
const answer: Event = {
  type: 'input.received',
  batchId: 'b1',
  stepId: 'plan',
  by: 'ada',
  via: 'terminal',
  answers: [{ q: 'Which name?', answer: '--json' }],
};

/** Attempt `n` of `plan`, scheduled as `how` says and started in a session that resumes `resumes`. */
const running = (
  n: number,
  how: { route?: ScheduleRoute; retry?: true; answered?: true } = {},
  resumes?: number,
): Event[] => [
  { type: 'step.scheduled', batchId: 'b1', stepId: 'plan', attempt: n, deadlineAt, ...how },
  {
    type: 'step.started',
    at,
    batchId: 'b1',
    stepId: 'plan',
    attempt: n,
    session: {
      id: id(n),
      ...(resumes === undefined ? {} : { resumes: id(resumes) }),
      worktree: `work/b1/plan/${n}`,
    },
    worktree: {
      repo: 'acme/api',
      path: `work/b1/plan/${n}`,
      branch: `foedrum/b1/plan/${n}`,
      commit: firstHead,
    },
  },
];
const ended = (n: number, outcome: StepOutcome): Event => ({
  type: 'step.finished',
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
  ended(2, crashed),
  ...running(3, { retry: true }, 2),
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
        ended(2, asking),
        answer,
        ...running(3, { answered: true }, 2),
      ];
      assert.deepStrictEqual(stepOf(batchOf(events)).joined?.get(3)?.reviews, [95]);
    });

    it('keeps none for a retry when every recorded review was acted on already', () => {
      const events = [...brewing, ended(2, crashed), ...running(3, { retry: true }, 2)];
      assert.equal(stepOf(batchOf(events)).joined, undefined);
    });

    it('keeps none for an attempt that is no retry and answers nothing', () => {
      const events = [...brewing, reviewsRead([late]), ended(2, crashed), ...running(3)];
      assert.equal(stepOf(batchOf(events)).joined, undefined);
    });

    it('keeps none for a retry of a round sent back for its failing checks', () => {
      const events = [
        ...openedOnTap(),
        checksFinished('b1', firstHead),
        ...running(2, { route: checksRoute() }),
        reviewsRead([late]),
        ended(2, crashed),
        ...running(3, { retry: true }, 2),
      ];
      assert.equal(stepOf(batchOf(events)).joined, undefined);
    });

    it('keeps none for a retry of a review round with no record of reviews at all', () => {
      const events = [
        ...openedOnTap(),
        ...running(2, { route: reviewRoute([81]) }),
        ended(2, crashed),
        ...running(3, { retry: true }, 2),
      ];
      assert.equal(stepOf(batchOf(events)).joined, undefined);
    });

    it('keeps none for a retry when the only record of reviews is of another pull request', () => {
      const events = [
        ...openedOnTap(),
        { ...reviewsRead([late]), pullRequest: elsewhere },
        ...running(2, { route: reviewRoute([81]) }),
        ended(2, crashed),
        ...running(3, { retry: true }, 2),
      ];
      assert.equal(stepOf(batchOf(events)).joined, undefined);
    });

    it("reads each round's reviews up to an attempt and of the whole round, not another round's", () => {
      const events = [
        ...retried,
        reviewsRead([asked(97, 'Again.')]),
        ended(3, crashed),
        ...running(4, { retry: true }, 3),
        ended(4, { kind: 'succeeded', output: null }),
        // A second round of the same step, sent back for review 99, with its own retry.
        ...running(5, { route: reviewRoute([99]) }),
        reviewsRead([asked(101, 'Once more.')]),
        ended(5, crashed),
        ...running(6, { retry: true }, 5),
      ];
      const step = stepOf(batchOf(events));
      assert.deepStrictEqual(joinedUpTo(step, 3), [95]);
      assert.deepStrictEqual(joinedUpTo(step, 4), [95, 97]);
      assert.deepStrictEqual(joinedOfRound(step, 2), [95, 97]);
      assert.deepStrictEqual(joinedUpTo(step, 6), [101]);
      assert.deepStrictEqual(joinedOfRound(step, 5), [101]);
    });
  });

  describe('the attempt plans', () => {
    const loaded = loadRecipes({
      recipes: [
        {
          path: 'recipes/ale.jsonc',
          text: recipeText(
            'ale',
            [{ id: 'plan', brewer: 'brewmaster' }, { action: 'openPullRequest' }],
            { testFirst: false },
          ),
        },
      ],
      brewers: [{ path: 'brewers/brewmaster.md', text: brewerText('brewmaster') }],
    });
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    const plans = (events: readonly Event[]) =>
      createAttemptPlans({
        state: () => fold([...events]),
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

    it('gives a retry that resumes its session the review it took on as an input of its own', async () => {
      const { prompt } = await planned(retried, 3);
      const text = route.exec(prompt)?.[1] ?? '';
      assert.match(text, /got more changes asked for in its reviews while this round ran:/);
      assert.match(text, /- Review 95 by dave on c{40}:\n {4}Rename it\./);
      assert.match(text, /- dave on src\/new\.ts line 5:\n {4}Drop this\./);
      // The session read the review that sent the round back: it is not given again.
      assert.doesNotMatch(prompt, /Review 81|Name the flag\./);
    });

    it('gives an attempt that answers a question and resumes its session the review as well', async () => {
      const events = [
        ...brewing,
        reviewsRead([late]),
        ended(2, asking),
        answer,
        ...running(3, { answered: true }, 2),
      ];
      const { prompt } = await planned(events, 3);
      assert.match(route.exec(prompt)?.[1] ?? '', /- Review 95 by dave on c{40}:/);
      assert.match(prompt, /--json/);
    });

    it('gives a retry that took no review on no review input', async () => {
      const events = [...brewing, ended(2, crashed), ...running(3, { retry: true }, 2)];
      const { prompt } = await planned(events, 3);
      assert.doesNotMatch(prompt, /got more changes asked for|Review 95|Rename it\./);
    });

    it('reads a retry on a fresh session the route input with both reviews, once each', async () => {
      const events = [
        ...brewing,
        reviewsRead([late]),
        ended(2, crashed),
        ...running(3, { retry: true }),
      ];
      const { prompt } = await planned(events, 3);
      const text = route.exec(prompt)?.[1] ?? '';
      assert.match(text, /got changes asked for in its reviews:/);
      assert.equal(text.match(/- Review 81 by ada/g)?.length, 1);
      assert.equal(text.match(/- Review 95 by dave/g)?.length, 1);
    });

    it('plans no route and no review input for a step the batch does not have', () => {
      const batch = batchOf(retried);
      const ref = { batchId: 'b1', stepId: 'missing', attempt: 3 };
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

  describe("Foedrum's reply", () => {
    it("names the remarks of the review the round's retry took on, with those of the review that sent it back", () => {
      const events = [...retried, ended(3, { kind: 'succeeded', output: doneWith([]) as null })];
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
  });
});
