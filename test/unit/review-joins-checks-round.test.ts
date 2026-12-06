// A review body that joins a round sent back for its failing checks is a remark of its own (#1485,
// ADR 0534): the round's brewer is asked to answer it apart from the check's one finding, and a
// disposition is matched to it only when the brewer gave one for it, so the one no-file disposition
// meant for the failed check never answers the body. The state of a round that took a review on is
// built from the fold's, with the review in the round's `joined` as a retry of a review round has it.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { reviewAnswers } from '../../src/engine/review-remarks.ts';
import { reviewReplyEffects } from '../../src/engine/review-reply.ts';
import type { AskedReview, Event, ScheduleRoute } from '../../src/schemas/events.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import { answeredRound, checksRoute, doneWith, reviewsRead } from '../helpers/answered-round.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { claudeModels } from '../helpers/models.ts';
import {
  checksFinished,
  firstHead,
  fixPullRequest,
  OPEN,
  openedOnTap,
} from '../helpers/open-pull-request.ts';
import { id } from '../helpers/session-events.ts';

const at = '2026-10-15T12:00:00.000Z';
const deadlineAt = '2026-10-15T13:00:00.000Z';

/** Review 95, read while the round for the failing checks brews: a body and no comment. */
const bodyOnly: AskedReview = {
  id: 95,
  by: 'dave',
  commit: firstHead,
  body: 'Rename it.',
  comments: [],
};
/** The same review with one line comment besides its body. */
const withComment: AskedReview = {
  ...bodyOnly,
  comments: [{ path: 'src/new.ts', line: 5, body: 'Drop this.' }],
};

type State = ReturnType<typeof fold>;

/** `state` with the reviews `ids` taken on by the round attempt `n` of `plan` belongs to. */
const tookOn = (state: State, n: number, ids: number[]): State => {
  const batch = state.batches.get('b1');
  assert.ok(batch);
  const step = batch.steps.get('plan');
  assert.ok(step);
  const joined = new Map([[n, { pullRequest: fixPullRequest, reviews: ids }]]);
  const steps = new Map(batch.steps).set('plan', { ...step, joined });
  return { ...state, batches: new Map(state.batches).set('b1', { ...batch, steps }) };
};

/**
 * The batch whose round for the failing checks of the first head took `reviews` on and answered with
 * `dispositions`, then pushed; the batch is On tap again.
 */
const checksRound = (dispositions: readonly unknown[], reviews: AskedReview[] = [bodyOnly]) => {
  const events = [
    ...openedOnTap(),
    checksFinished('b1', firstHead),
    reviewsRead(reviews),
    ...answeredRound(checksRoute(), doneWith(dispositions)),
  ];
  return tookOn(
    fold(events),
    2,
    reviews.map(({ id }) => id),
  );
};

const batchOf = (state: State) => {
  const found = state.batches.get('b1');
  assert.ok(found);
  return found;
};

/** What each remark of the answered review rounds of `state` is, with the disposition it was given. */
const answered = (state: State) =>
  reviewAnswers(batchOf(state)).flatMap(({ remarks }) =>
    remarks.map(({ remark, disposition }) => [remark.file, remark.line, disposition?.disposition]),
  );

describe('a review body that joins a round sent back for its failing checks (#1485, ADR 0534)', () => {
  describe('the answers of the round', () => {
    it('leaves the body open when the brewer answered only the check, with a fix', () => {
      assert.deepStrictEqual(answered(checksRound([{ disposition: 'fixed' }])), [
        [undefined, undefined, undefined],
      ]);
    });

    it('leaves the body open when the brewer judged only the check not this change’s', () => {
      const judged = [
        { disposition: 'not-this-changes', why: 'A runner limit, not a file we touch' },
      ];
      assert.deepStrictEqual(answered(checksRound(judged)), [[undefined, undefined, undefined]]);
    });

    it('gives the body the disposition the brewer gave for it after the check’s, and no other', () => {
      const given = [
        { disposition: 'fixed' },
        { disposition: 'dismissed', why: 'The name is the one the order asks for' },
      ];
      assert.deepStrictEqual(answered(checksRound(given)), [[undefined, undefined, 'dismissed']]);
    });

    it('leaves the body open when only the review’s comment was answered besides the check', () => {
      const given = [
        { disposition: 'fixed' },
        { disposition: 'fixed', file: 'src/new.ts', line: 5 },
      ];
      assert.deepStrictEqual(answered(checksRound(given, [withComment])), [
        [undefined, undefined, undefined],
        ['src/new.ts', 5, 'fixed'],
      ]);
    });

    it('names the review the round took on, with its remarks, as the round’s answer', () => {
      const [judged] = reviewAnswers(batchOf(checksRound([{ disposition: 'fixed' }])));
      assert.deepStrictEqual(
        judged?.reviews.map(({ id }) => id),
        [95],
      );
      assert.equal(judged?.pullRequest, fixPullRequest);
    });

    it('answers no remark of a round for its failing checks that took no review on', () => {
      const events = [
        ...openedOnTap(),
        checksFinished('b1', firstHead),
        reviewsRead([bodyOnly]),
        ...answeredRound(checksRoute(), doneWith([{ disposition: 'fixed' }])),
      ];
      assert.deepStrictEqual(reviewAnswers(batchOf(fold(events))), []);
    });
  });

  describe("Foedrum's reply", () => {
    const replied = async (state: State) => {
      const posted: string[] = [];
      const effects = reviewReplyEffects({
        host: {
          find: async () => undefined,
          create: async (_repo, _number, body) => {
            posted.push(body);
            return 700 + posted.length;
          },
        },
      });
      for (const key of effects.due(state, 'b1')) await effects.target.apply(effectKey.encode(key));
      return posted;
    };

    it('says the body is open when the brewer answered only the check', async () => {
      const [reply] = await replied(checksRound([{ disposition: 'fixed' }]));
      assert.match(reply ?? '', /review 95 by dave/);
      const line = reply?.split('\n').find((each) => each.includes('the change as a whole')) ?? '';
      assert.equal(line, '- the change as a whole: open');
    });

    it('says the disposition the brewer gave the body, not the check’s', async () => {
      const given = [
        { disposition: 'fixed' },
        { disposition: 'dismissed', why: 'As the order says' },
      ];
      const [reply] = await replied(checksRound(given));
      const line = reply?.split('\n').find((each) => each.includes('the change as a whole')) ?? '';
      assert.equal(line, '- the change as a whole: dismissed: As the order says');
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

    /** Attempt `n` of `plan`, scheduled along `route` and started in a session of its own. */
    const running = (n: number, route: ScheduleRoute): Event[] => [
      { type: 'step.scheduled', batchId: 'b1', stepId: 'plan', attempt: n, deadlineAt, route },
      {
        type: 'step.started',
        at,
        batchId: 'b1',
        stepId: 'plan',
        attempt: n,
        session: { id: id(n), worktree: `work/b1/plan/${n}` },
        worktree: {
          repo: 'acme/api',
          path: `work/b1/plan/${n}`,
          branch: `foedrum/b1/plan/${n}`,
          commit: firstHead,
        },
      },
    ];
    /** The round for the failing checks, running as attempt 2, after the review was read. */
    const brewing = (reviews: AskedReview[]): Event[] => [
      ...openedOnTap(),
      checksFinished('b1', firstHead),
      reviewsRead(reviews),
      ...running(2, checksRoute()),
    ];

    const plans = (events: readonly Event[], shaped: (state: State) => State = (state) => state) =>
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
    const ref = { batchId: 'b1', stepId: 'plan', attempt: 2 };
    const joining = (reviews: AskedReview[]) =>
      plans(brewing(reviews), (state) =>
        tookOn(
          state,
          2,
          reviews.map(({ id }) => id),
        ),
      );

    it('asks for the one finding about the failed check, then for the body, which is a remark of its own', () => {
      assert.deepStrictEqual(joining([bodyOnly]).limits(ref).findingsRoute, {
        from: OPEN,
        findings: [{}, {}],
      });
    });

    it('asks for the comments of the review after the check and the body', () => {
      assert.deepStrictEqual(joining([withComment]).limits(ref).findingsRoute, {
        from: OPEN,
        findings: [{}, {}, { file: 'src/new.ts', line: 5 }],
      });
    });

    it('asks for none when the record left the comments of the review it took on out', () => {
      const cut = { ...withComment, more: 3 };
      assert.equal(joining([cut]).limits(ref).findingsRoute, undefined);
    });

    it('gives the brewer the failed check and the review it took on, once each', async () => {
      const { prompt } = await joining([withComment]).plan({
        ref,
        limits: { outDoc: { file: 'brew.md', schema: OutDocFrontmatter } },
      });
      assert.match(prompt, /ci \/ test \(check run\): failure/);
      assert.equal(prompt.match(/- Review 95 by dave on c{40}:\n {4}Rename it\./g)?.length, 1);
      assert.equal(prompt.match(/- dave on src\/new\.ts line 5:\n {4}Drop this\./g)?.length, 1);
    });

    it('asks for the one finding about the failed check of a round that took no review on', () => {
      assert.deepStrictEqual(plans(brewing([bodyOnly])).limits(ref).findingsRoute, {
        from: OPEN,
        findings: [{}],
      });
    });
  });
});
