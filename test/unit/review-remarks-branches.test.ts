// The edges of what a review round hands its brewer, the Tasters after it and the reviewer
// (ADR 0432): a route that names a review the batch never recorded, a round whose brewer did not
// succeed, a Taster's earlier rounds before and after a review round, the reply for a remark with no
// why, and the stops a round's count and a second failure of the same checks come to. Pure: events
// folded, and a fake of the code host's comments.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { earlierRoundsOf } from '../../src/brewers/attempt-rounds.ts';
import { findingsRouteOf, routeOf } from '../../src/brewers/attempt-routes.ts';
import { describeLane } from '../../src/cli/status.ts';
import { type Context, decide } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { type Batch, fold } from '../../src/engine/fold.ts';
import { reviewAnswers, reviewsOfRoute } from '../../src/engine/review-remarks.ts';
import { reviewReplyEffects } from '../../src/engine/review-reply.ts';
import type { Event, StuckReason } from '../../src/schemas/events.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import {
  answeredRound,
  askedReview,
  doneWith,
  reviewRoundEvents,
  reviewRoute,
  reviewsRead,
} from '../helpers/answered-round.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { fakeReviewThreads } from '../helpers/fake-review-threads.ts';
import { reviewThenFindingsRound } from '../helpers/later-findings-round.ts';
import {
  checksFinished,
  firstHead,
  fixPullRequest,
  fixRound,
  OPEN,
  openedOnTap,
  secondHead,
} from '../helpers/open-pull-request.ts';

const at = '2026-10-15T12:00:00.000Z';
const later = '2026-10-15T12:30:00.000Z';
const deadlineAt = '2026-10-15T13:00:00.000Z';
const round = { batchId: 'b1', stepId: 'plan', attempt: 2 };

const batchOf = (events: readonly Event[]): Batch => {
  const found = fold(events).batches.get('b1');
  assert.ok(found, 'the events fold to no batch b1');
  return found;
};

/** A route of the checks of the head, which names no review. */
const checksOf = {
  from: OPEN,
  why: 'pull_request',
  pullRequest: fixPullRequest,
  head: firstHead,
} as const;

/** The same route, sent back for the reviews `ids`. */
const askedFor = (ids: number[]) => ({ ...checksOf, cause: 'review', reviews: ids }) as const;

describe('the reviews a route names, as the batch recorded them (#1177, ADR 0432)', () => {
  it('gives the recorded review of an id and counts an id the batch never recorded as unrecorded', () => {
    const batch = batchOf([...openedOnTap(), reviewsRead()]);
    assert.deepStrictEqual(reviewsOfRoute(batch, askedFor([81, 99])), {
      reviews: [askedReview],
      unrecorded: [99],
    });
  });

  it('counts every id as unrecorded when the batch recorded no review at all', () => {
    const batch = batchOf(openedOnTap());
    assert.deepStrictEqual(reviewsOfRoute(batch, askedFor([81])), {
      reviews: [],
      unrecorded: [81],
    });
  });

  it('names no review for a route that holds none', () => {
    const batch = batchOf([...openedOnTap(), reviewsRead()]);
    assert.deepStrictEqual(reviewsOfRoute(batch, checksOf), { reviews: [], unrecorded: [] });
  });

  it('tells the brewer a review it names is no longer the latest record when the batch has none', () => {
    const batch = batchOf([...openedOnTap(), ...answeredRound(reviewRoute([81]), doneWith([]))]);
    const planned = routeOf(batch, round, () => undefined);
    assert.ok(planned, 'the review round has no route input');
    assert.ok(
      planned.text.includes(
        'Review 81 asked for changes; the record of it is no longer the latest.',
      ),
      planned.text,
    );
  });

  it('asks for no disposition of a review the batch recorded none of', () => {
    const batch = batchOf([...openedOnTap(), ...answeredRound(reviewRoute([81]), doneWith([]))]);
    assert.equal(
      findingsRouteOf(batch, round, () => undefined),
      undefined,
    );
  });
});

describe('the review rounds that were answered (#1177, ADR 0432)', () => {
  /** A review round of plan attempt 2 whose brewer has no outcome yet, or `outcome`. */
  const sent = (outcome?: StepOutcome): Event[] => [
    ...openedOnTap(),
    reviewsRead(),
    eventBuilders['step.scheduled']({
      batchId: 'b1',
      stepId: 'plan',
      attempt: 2,
      deadlineAt,
      route: reviewRoute([81]),
    }),
    eventBuilders['step.started']({ at, batchId: 'b1', stepId: 'plan', attempt: 2 }),
    ...(outcome === undefined
      ? []
      : [
          eventBuilders['step.finished']({
            at,
            batchId: 'b1',
            stepId: 'plan',
            attempt: 2,
            outcome,
          }),
        ]),
  ];

  it('holds the round its brewer succeeded in, as the control of the cases below', () => {
    const answers = reviewAnswers(batchOf(reviewRoundEvents([])));
    assert.equal(answers.length, 1);
    assert.equal(answers[0]?.stepId, 'plan');
    assert.equal(answers[0]?.attempt, 2);
  });

  it('holds no round whose brewer has not finished', () => {
    assert.deepStrictEqual(reviewAnswers(batchOf(sent())), []);
  });

  it('holds no round whose brewer finished without succeeding', () => {
    assert.deepStrictEqual(reviewAnswers(batchOf(sent({ kind: 'cancelled' }))), []);
  });

  it('holds no round of an attempt whose step the batch does not hold', () => {
    const batch = batchOf(reviewRoundEvents([]));
    assert.equal(reviewAnswers(batch).length, 1);
    const ghost = { ...batch, path: [...(batch.path ?? []), { stepId: 'ghost', attempt: 1 }] };
    assert.equal(reviewAnswers(ghost).length, 1);
    assert.deepStrictEqual(
      reviewAnswers({ ...batch, path: [{ stepId: 'ghost', attempt: 1 }] }),
      [],
    );
  });

  const dispositionOf = (batch: Batch, file: string): string | undefined =>
    reviewAnswers(batch)[0]?.remarks.find(({ remark }) => remark.file === file)?.disposition
      ?.disposition;

  it('gives a dismissed remark the last disposition of the run: the fix of a later findings round (#1323)', () => {
    const batch = batchOf(
      reviewThenFindingsRound(
        [{ file: 'src/old.ts', disposition: 'dismissed', why: 'it is the demo entry point' }],
        [{ file: 'src/old.ts', disposition: 'fixed' }],
      ),
    );
    assert.equal(reviewAnswers(batch).length, 1);
    assert.equal(dispositionOf(batch, 'src/old.ts'), 'fixed');
  });

  it('keeps the first disposition of a remark the later findings round did not answer: regression test (#1323)', () => {
    const batch = batchOf(
      reviewThenFindingsRound(
        [{ file: 'src/old.ts', disposition: 'dismissed', why: 'it is the demo entry point' }],
        [{ file: 'src/cli.ts', line: 12, disposition: 'fixed' }],
      ),
    );
    assert.equal(dispositionOf(batch, 'src/old.ts'), 'dismissed');
  });
});

describe('the earlier rounds of a Taster around a review round (#1177, ADR 0191, ADR 0432)', () => {
  const approval = {
    status: 'done',
    summary: 'Nothing to change',
    assumptions: [],
    verdict: 'approve',
    findings: [],
  };
  /** Taster attempt 1 before the pull request opened, a review round, then Taster attempt 2, started. */
  const events = (): Event[] => {
    const opened = openedOnTap();
    const open = opened.findIndex((e) => e.type === 'step.scheduled' && e.stepId === OPEN);
    return [
      ...opened.slice(0, open),
      eventBuilders['step.scheduled']({
        batchId: 'b1',
        stepId: 'taste',
        attempt: 1,
        deadlineAt: later,
      }),
      eventBuilders['step.started']({ at: later, batchId: 'b1', stepId: 'taste', attempt: 1 }),
      eventBuilders['step.finished']({
        at: later,
        batchId: 'b1',
        stepId: 'taste',
        attempt: 1,
        outcome: { kind: 'succeeded', output: approval as unknown as null },
      }),
      ...opened.slice(open),
      reviewsRead(),
      ...answeredRound(reviewRoute([81]), doneWith([{ disposition: 'pre-existing', why: 'old' }])),
      eventBuilders['step.scheduled']({
        batchId: 'b1',
        stepId: 'taste',
        attempt: 2,
        deadlineAt: later,
      }),
      eventBuilders['step.started']({ at: later, batchId: 'b1', stepId: 'taste', attempt: 2 }),
    ];
  };

  it('reads a review round that ran before the attempt it prepares', () => {
    const rounds = earlierRoundsOf(batchOf(events()), {
      batchId: 'b1',
      stepId: 'taste',
      attempt: 2,
    });
    assert.deepStrictEqual(
      rounds.map(({ step }) => step),
      ['taste#1', 'plan#2'],
    );
  });

  it('leaves out a review round that ran after the attempt it prepares', () => {
    const rounds = earlierRoundsOf(batchOf(events()), {
      batchId: 'b1',
      stepId: 'taste',
      attempt: 1,
    });
    assert.deepStrictEqual(rounds, []);
  });

  it('holds no round for a batch that has run no step yet', () => {
    const rounds = earlierRoundsOf(batchOf(openedOnTap().slice(0, 2)), {
      batchId: 'b1',
      stepId: 'taste',
      attempt: 1,
    });
    assert.deepStrictEqual(rounds, []);
  });
});

describe('the reply on the pull request, at the edges (#1177, ADR 0432)', () => {
  const host = (posted: string[] = []) => ({
    find: async () => undefined,
    create: async (_repo: string, _number: number, body: string) => posted.push(body),
  });

  it('says what a brewer decided with no why, and nothing after it', async () => {
    const posted: string[] = [];
    const effects = reviewReplyEffects({ host: host(posted), threads: fakeReviewThreads().host });
    const events = reviewRoundEvents([{ file: 'src/cli.ts', line: 12, disposition: 'fixed' }]);
    const keys = effects
      .due(fold(events), 'b1')
      .filter(({ effect }) => effect === 'reply')
      .map((key) => effectKey.encode(key));
    assert.equal(keys.length, 1);
    for (const key of keys) await effects.target.apply(key);
    const lines = (posted[0] ?? '').split('\n');
    assert.ok(lines.includes('- src/cli.ts:12: fixed'), lines.join('\n'));
  });

  it('is due for nothing for a batch the state does not hold', () => {
    const effects = reviewReplyEffects({ host: host(), threads: fakeReviewThreads().host });
    assert.deepStrictEqual(effects.due(fold(reviewRoundEvents([])), 'b9'), []);
  });

  it('refuses to find or post a reply that was never due', async () => {
    const effects = reviewReplyEffects({ host: host(), threads: fakeReviewThreads().host });
    const key = effectKey.encode({ batchId: 'b1', stepId: 'plan', attempt: 2, effect: 'reply' });
    await assert.rejects(effects.target.find(key), /No review reply/);
    await assert.rejects(effects.target.apply(key), /No review reply/);
  });
});

describe('the stops of a pull request that failed its checks (#1177, ADR 0432)', () => {
  const rerun: StuckReason = {
    kind: 'pull_request_failed',
    stepId: OPEN,
    pullRequest: fixPullRequest,
    head: firstHead,
    rounds: 2,
    failed: [],
    more: 0,
    cause: { kind: 'rerun' },
  };

  it('says the checks failed again when they ran again, on which head and after how many rounds', () => {
    const batch: Batch = {
      ...batchOf(openedOnTap()),
      lane: {
        kind: 'stuck',
        reason: rerun,
        options: ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
        remindAt: '2026-10-17T12:00:00.000Z',
      },
    };
    const { detail } = describeLane(batch, '100');
    assert.ok(
      detail.startsWith(
        `${fixPullRequest} failed again on ${firstHead} when its checks ran again at ${OPEN} after 2 rounds`,
      ),
      detail,
    );
  });

  // A round was used, its limit is one, and the recipe cannot say how many rounds it counted.
  const used = [
    ...openedOnTap(),
    checksFinished('b1', firstHead),
    ...fixRound('b1', firstHead, secondHead),
    checksFinished('b1', secondHead),
  ];
  const ale = (counts: boolean): Context => {
    const recipe = fakeRecipe({
      steps: ['plan', OPEN],
      actions: { [OPEN]: 'openPullRequest' },
      routes: { [OPEN]: { pull_request: 'plan' } },
      maxRounds: 1,
      pullRequests: [],
    });
    return {
      now: new Date(at),
      reminderMs: 1_000,
      routingMs: 1_000,
      recipes: fakeRecipes({ ale: counts ? recipe : { ...recipe, rounds: () => undefined } }),
    };
  };
  const roundsOfStop = (context: Context): number | undefined => {
    const decided = decide(
      fold(used),
      {
        kind: 'fix_pull_request',
        batchId: 'b1',
        pullRequest: fixPullRequest,
        head: secondHead,
        cause: { kind: 'checks' },
      },
      context,
    );
    assert.equal(decided.kind, 'accepted');
    const [stuck] = decided.kind === 'accepted' ? decided.events : [];
    assert.ok(stuck?.type === 'batch.stuck', JSON.stringify(stuck));
    assert.ok(stuck.reason.kind === 'pull_request_failed');
    return stuck.reason.rounds;
  };

  it('counts the rounds the recipe counted in the stop of the rounds used', () => {
    assert.equal(roundsOfStop(ale(true)), 1);
  });

  it('counts none in the stop when the recipe has no count of its rounds', () => {
    assert.equal(roundsOfStop(ale(false)), 0);
  });
});
