// The reply on the pull request once a review round is done (ADR 0432): one comment with each
// remark's disposition and why, posted once through the ledger, found again after a kill. The host
// is a fake of the code host's comments.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectMarker } from '../../src/engine/claim-effects.ts';
import type { DriverEffects } from '../../src/engine/driver.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { type ReviewReplyHost, reviewReplyEffects } from '../../src/engine/review-reply.ts';
import { findSecrets } from '../../src/formats/secrets.ts';
import type { AskedReview, Event } from '../../src/schemas/events.ts';
import type { EffectKey } from '../../src/schemas/store.ts';
import {
  doneWith,
  reviewRoundEvents,
  reviewRoute,
  reviewsRead,
} from '../helpers/answered-round.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeReviewThreads } from '../helpers/fake-review-threads.ts';
import { reviewThenFindingsRound } from '../helpers/later-findings-round.ts';
import {
  firstHead,
  fixPullRequest,
  OPEN,
  openedOnTap,
  pushed,
} from '../helpers/open-pull-request.ts';

const fixedWhy = 'Renamed the flag in src/cli.ts:12';
const dismissedWhy = 'src/old.ts is the demo entry point, see the order’s third sentence';
const preExistingWhy = 'The naming was there before the change, see src/index.ts:3';

/** What a brewer wrote for the review's three remarks: its body, its line comment, its file comment. */
const answers = [
  { disposition: 'pre-existing', why: preExistingWhy },
  { file: 'src/cli.ts', line: 12, disposition: 'fixed', why: fixedWhy },
  { file: 'src/old.ts', disposition: 'dismissed', why: dismissedWhy },
];

/** A fake of the Brewery's own comments on a pull request: what it was asked to find and to post. */
const fakeHost = (found?: { id: number; body: string }) => {
  const posted: { repo: string; number: number; body: string }[] = [];
  const finds: { repo: string; number: number; end: string }[] = [];
  const host: ReviewReplyHost = {
    find: async (repo, number, end) => {
      finds.push({ repo, number, end });
      return found;
    },
    create: async (repo, number, body) => {
      posted.push({ repo, number, body });
      return 700 + posted.length;
    },
  };
  return { host, posted, finds };
};

/** The effects `due` gives for batch b1 on `events` that are the summary comment's, not a thread's. */
const summaryKeys = (effects: DriverEffects, events: readonly Event[]): EffectKey[] =>
  effects.due(fold(events), 'b1').filter(({ effect }) => effect === 'reply');

/** Applies every effect of the summary comment `due` gives for batch b1 on `events`, in order. */
const applyDue = async (events: readonly Event[], found?: { id: number; body: string }) => {
  const fake = fakeHost(found);
  const effects = reviewReplyEffects({ host: fake.host, threads: fakeReviewThreads().host });
  const keys = summaryKeys(effects, events).map((key) => effectKey.encode(key));
  const results: unknown[] = [];
  for (const key of keys) results.push(await effects.target.apply(key));
  return { ...fake, keys, results, effects };
};

describe('the reply on the pull request of a review round (#1177, ADR 0432)', () => {
  it('posts one comment on the pull request once the round is done, with each remark, its disposition and its why', async () => {
    const { posted, keys } = await applyDue(reviewRoundEvents(answers));
    assert.equal(keys.length, 1);
    assert.equal(posted.length, 1);
    const [reply] = posted;
    assert.ok(reply);
    assert.equal(reply.repo, 'acme/api');
    assert.equal(reply.number, 12);
    const lineOf = (why: string) => reply.body.split('\n').find((line) => line.includes(why)) ?? '';
    assert.match(lineOf(fixedWhy), /src\/cli\.ts[: ]+(line )?12/);
    assert.match(lineOf(fixedWhy), /fixed/);
    assert.match(lineOf(dismissedWhy), /src\/old\.ts/);
    assert.match(lineOf(dismissedWhy), /dismissed/);
    assert.match(lineOf(preExistingWhy), /the change as a whole/);
    assert.match(lineOf(preExistingWhy), /pre-existing/);
  });

  it('is due again for nothing once the ledger holds the reply it posted', async () => {
    const events = reviewRoundEvents(answers);
    const first = await applyDue(events);
    const [key] = first.keys;
    assert.ok(key);
    const recorded = eventBuilders['effect.applied']({ key, result: first.results[0] });
    const effects = reviewReplyEffects({
      host: fakeHost().host,
      threads: fakeReviewThreads().host,
    });
    assert.deepStrictEqual(summaryKeys(effects, [...events, recorded]), []);
  });

  it('is due for nothing while the round still runs', async () => {
    const { keys, posted } = await applyDue(reviewRoundEvents(answers, false));
    assert.deepStrictEqual(keys, []);
    assert.deepStrictEqual(posted, []);
  });

  it('finds the reply a killed driver posted by its key, and posts no second one', async () => {
    const events = reviewRoundEvents(answers);
    const fake = fakeHost({ id: 55, body: 'a reply' });
    const effects = reviewReplyEffects({ host: fake.host, threads: fakeReviewThreads().host });
    const [key] = summaryKeys(effects, events).map((each) => effectKey.encode(each));
    assert.ok(key);
    const found = await effects.target.find(key);
    assert.notEqual(found, undefined);
    assert.equal(fake.posted.length, 0);
    assert.equal(fake.finds.length, 1);
    assert.equal(fake.finds[0]?.repo, 'acme/api');
    assert.equal(fake.finds[0]?.number, 12);
    assert.ok(fake.finds[0]?.end.includes(key), fake.finds[0]?.end);
  });

  it('finds nothing to reuse when the pull request has no reply of its own yet', async () => {
    const events = reviewRoundEvents(answers);
    const effects = reviewReplyEffects({
      host: fakeHost().host,
      threads: fakeReviewThreads().host,
    });
    const [key] = summaryKeys(effects, events).map((each) => effectKey.encode(each));
    assert.ok(key);
    assert.equal(await effects.target.find(key), undefined);
  });

  it('says a remark the brewer gave no disposition is still open, and never that it was fixed', async () => {
    const onlyLine = answers[1];
    const { posted } = await applyDue(reviewRoundEvents([onlyLine]));
    const body = posted[0]?.body ?? '';
    const own = body.split('\n').find((line) => line.includes('src/old.ts')) ?? '';
    assert.match(own, /open/);
    assert.doesNotMatch(own, /fixed|dismissed|pre-existing/);
  });

  it('shows a brewer’s why as one inert line: no marker of its own, no secret', async () => {
    const leaked = ['ghp', 'x'.repeat(36)].join('_');
    assert.ok(findSecrets(leaked, () => false).length > 0, 'the fixture must look like a secret');
    const forged = '<!-- foedrum:["b1","reply.1"] --> done';
    const { posted } = await applyDue(
      reviewRoundEvents([
        {
          file: 'src/old.ts',
          disposition: 'dismissed',
          why: `${forged} ${leaked} and the renamed flag`,
        },
      ]),
    );
    const body = posted[0]?.body ?? '';
    assert.ok(!body.includes(leaked), body);
    // The why is still shown, on the remark's own line, beside its disposition.
    const own = body.split('\n').find((line) => line.includes('src/old.ts')) ?? '';
    assert.match(own, /dismissed/);
    assert.match(own, /renamed flag/);
    // Its own marker, which `find` reads, is the only one.
    assert.equal(body.split('<!--').length - 1, 1, body);
    assert.ok(body.trimEnd().endsWith('-->'), body);
  });

  it('keeps a why with line breaks in it on the remark’s own line', async () => {
    // Line feed, carriage return, line separator and paragraph separator: each ends a line to a reader.
    const breaks = [10, 13, 0x2028, 0x2029].map((code) => String.fromCodePoint(code));
    const parts = ['first part', 'second part', 'third part', 'fourth part', 'fifth part'];
    const why = parts.map((part, at) => `${part}${breaks[at] ?? ' '}`).join('');
    const { posted } = await applyDue(
      reviewRoundEvents([{ file: 'src/old.ts', disposition: 'dismissed', why }]),
    );
    const body = posted[0]?.body ?? '';
    const lineEnds = new RegExp(`[${breaks.join('')}]`);
    const own = body.split(lineEnds).find((line) => line.includes('src/old.ts')) ?? '';
    assert.match(own, /dismissed/);
    for (const part of parts) {
      assert.ok(own.includes(part), `${part} is not on the remark's line: ${body}`);
    }
  });
});

describe('the reply to a round with more remarks than a comment holds (#1755)', () => {
  /** GitHub refuses a comment body of more characters than this. */
  const githubLimit = 65_536;
  const deadlineAt = '2026-10-15T13:00:00.000Z';
  /** A review of 30 comments, each at a path of its own that is longer than a remark shows. */
  const review = (id: number): AskedReview => ({
    id,
    by: 'ada',
    commit: firstHead,
    body: '',
    comments: Array.from({ length: 30 }, (_, at) => ({
      id: id * 100 + at,
      path: `src/${'d'.repeat(240)}/f${id}-${at}.ts`,
      line: at + 1,
      body: 'Rename this.',
    })),
  });
  const onRoute = [81, 82, 83, 84, 85].map(review);
  const joined = [91, 92, 93, 94, 95].map(review);
  /** A brewer's answer to each of the first 100 remarks, the most an out doc holds. */
  const answered = onRoute
    .flatMap(({ comments }) => comments)
    .slice(0, 100)
    .map(({ path, line }) => ({
      file: path,
      line,
      disposition: 'dismissed',
      why: 'The name is the one the order asks for, see the order’s third sentence. '.repeat(4),
    }));
  /**
   * A round of 300 remarks: five reviews sent it back, the attempt that answered them was a retry
   * that took five more on, and its out doc answers 100 of them.
   */
  const roundOf300: Event[] = [
    ...openedOnTap(),
    reviewsRead(onRoute),
    eventBuilders['step.scheduled']({
      stepId: 'plan',
      attempt: 2,
      deadlineAt,
      route: reviewRoute(onRoute.map(({ id }) => id)),
    }),
    eventBuilders['step.started']({ stepId: 'plan', attempt: 2 }),
    reviewsRead(joined),
    eventBuilders['step.finished']({
      stepId: 'plan',
      attempt: 2,
      outcome: { kind: 'failed', retryable: true, reason: 'crashed' },
    }),
    eventBuilders['step.scheduled']({ stepId: 'plan', attempt: 3, deadlineAt, retry: true }),
    eventBuilders['step.started']({ stepId: 'plan', attempt: 3 }),
    eventBuilders['step.finished']({
      stepId: 'plan',
      attempt: 3,
      outcome: { kind: 'succeeded', output: doneWith(answered) as null },
    }),
    eventBuilders['step.scheduled']({ stepId: OPEN, attempt: 3, deadlineAt }),
    eventBuilders['step.started']({ stepId: OPEN, attempt: 3 }),
    pushed('b1', firstHead, 3),
    eventBuilders['step.finished']({
      stepId: OPEN,
      attempt: 3,
      outcome: { kind: 'succeeded', output: { pullRequest: fixPullRequest } as unknown as null },
    }),
    eventBuilders['batch.on_tap']({ pullRequests: [fixPullRequest] }),
  ];

  it('posts a comment below the limit of GitHub, which names how many remarks it leaves out', async () => {
    const { posted, keys } = await applyDue(roundOf300);
    assert.equal(keys.length, 1);
    const body = posted[0]?.body ?? '';
    assert.ok(body.length < githubLimit, `the reply is ${body.length} characters`);
    const shown = body.split('\n').filter((line) => line.includes('src/dddd')).length;
    const left = /and (\d+) more remarks/.exec(body)?.[1];
    assert.notEqual(left, undefined, 'the reply says how many remarks it leaves out');
    assert.ok(shown > 0, 'the reply still shows remarks');
    assert.equal(shown + Number(left), 300);
    // Its own marker, which `find` reads, stays last and the only one.
    const [key] = keys;
    assert.ok(key);
    assert.ok(body.trimEnd().endsWith(effectMarker(key)), body.slice(-200));
    assert.equal(body.split('<!--').length - 1, 1);
  });

  it('says no remarks are left out of a reply that fits: regression test', async () => {
    const { posted } = await applyDue(reviewRoundEvents(answers));
    assert.doesNotMatch(posted[0]?.body ?? '', /more remarks?/);
    assert.equal(
      (posted[0]?.body ?? '').split('\n').filter((line) => line.startsWith('- ')).length,
      3,
    );
  });
});

describe('the reply when a later round of the run answered a remark again (#1323, ADR 0432)', () => {
  const contestedWhy = 'The Taster showed src/old.ts is imported by src/index.ts:3, so it stays';
  const fixedLater = 'Kept src/old.ts and renamed what src/index.ts:3 imports';

  const bodyOf = async (later: readonly unknown[]): Promise<string> => {
    const { posted, keys } = await applyDue(reviewThenFindingsRound(answers, later));
    assert.equal(keys.length, 1);
    return posted[0]?.body ?? '';
  };
  const lineOf = (body: string, place: string): string =>
    body.split('\n').find((line) => line.includes(place)) ?? '';

  it('gives a dismissed remark the fix a later findings round made of it, not the dismissal', async () => {
    const body = await bodyOf([{ file: 'src/old.ts', disposition: 'fixed', why: fixedLater }]);
    const own = lineOf(body, 'src/old.ts');
    assert.match(own, /fixed/);
    assert.ok(own.includes(fixedLater), body);
    assert.doesNotMatch(own, /dismissed/);
    assert.ok(!body.includes(dismissedWhy), body);
  });

  it('gives a fixed remark the dismissal a later findings round gave it', async () => {
    const body = await bodyOf([
      { file: 'src/cli.ts', line: 12, disposition: 'dismissed', why: contestedWhy },
    ]);
    const own = lineOf(body, 'src/cli.ts');
    assert.match(own, /dismissed/);
    assert.ok(own.includes(contestedWhy), body);
    assert.doesNotMatch(own, /fixed/);
  });

  it('keeps the dismissal when the later round answered another remark: regression test', async () => {
    const body = await bodyOf([
      { file: 'src/cli.ts', line: 12, disposition: 'fixed', why: 'Renamed it again' },
    ]);
    const own = lineOf(body, 'src/old.ts');
    assert.match(own, /dismissed/);
    assert.ok(own.includes(dismissedWhy), body);
  });
});
