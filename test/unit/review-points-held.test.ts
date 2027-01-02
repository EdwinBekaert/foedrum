// What holds of the problems a review records once they leave it: who a lesson's evidence names,
// when a lesson a list left out is offered again, what a problem sent back says, and how far the
// read for missed pull requests reaches. The pure parts over recorded events, and the miss reader
// on a fake fetch; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { fold } from '../../src/engine/fold.ts';
import { checkProposals, learningQuestion } from '../../src/engine/learning-list.ts';
import { lessonFactsOf } from '../../src/engine/learnings.ts';
import { recordMisses } from '../../src/engine/review-misses.ts';
import { remarksOf } from '../../src/engine/review-remarks.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { createGitHubClient } from '../../src/github/client.ts';
import { createGitHubReads } from '../../src/github/reads.ts';
import { githubMissReader } from '../../src/github/review-misses.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { LearningProposal } from '../../src/schemas/learning-list.ts';
import { answeredList, repitchOrdered } from '../helpers/answered-list.ts';
import { append } from '../helpers/barkeeper.ts';
import { sendBackRecipes } from '../helpers/barkeeper-issues.ts';
import { eventBuilders, problemDecidedEvent } from '../helpers/events.ts';
import { fakeFetch } from '../helpers/fake-fetch.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import { proposalOf } from '../helpers/learning-store.ts';
import { fixPullRequest, openedOnTap } from '../helpers/open-pull-request.ts';
import { oneReview, reviewedBatch } from '../helpers/review-lessons.ts';
import { reviewProblem } from '../helpers/review-verdict.ts';

/** A rule `id` proposed from `lessons` of batch `12-1`. */
const rule = (id: string, ...lessons: number[]): LearningProposal =>
  proposalOf(
    id,
    'Money is counted in cents',
    lessons.map((lesson) => ({
      batch: '12-1',
      lesson,
    })) as unknown as LearningProposal['sources'],
    { recipe: 'nip' },
  );

describe("the evidence of a person's lesson", () => {
  it('says a person, and never the name of their computer user', () => {
    const lesson = { batchId: '12-1', by: 'mona-laptop', always: true };
    const state = fold([
      ...reviewedBatch([reviewProblem(), reviewProblem({ number: 2 })]),
      problemDecidedEvent({ ...lesson, number: 1 }),
      problemDecidedEvent({ ...lesson, number: 2, via: 'once' }),
    ]);

    const [option = ''] = learningQuestion([rule('cents', 1, 2)], [], state).options;

    assert.match(option, /lesson#1: .*, said by a person evidence /);
    assert.match(option, /lesson#2: .*, said by a person, typed by the Barkeeper$/);
    assert.doesNotMatch(option, /mona/);
  });
});

describe('a lesson a list left out', () => {
  // The list's Cropper starts at 2026-10-15T12:00:00.000Z.
  const before = '2026-10-15T11:00:00.000Z';
  const lesson = (number: number, more: Record<string, unknown> = {}): Event =>
    problemDecidedEvent({ batchId: '12-1', number, always: true, at: before, ...more });
  const offered = [rule('cents', 1), rule('rates', 2)];
  /** The ids kept and refused of the two proposals when `list` left them out and 1 was said anew. */
  const checked = (list: readonly Event[]) => {
    const state = fold([
      ...reviewedBatch([reviewProblem(), reviewProblem({ number: 2 })]),
      lesson(1),
      lesson(2),
      ...repitchOrdered('20-1', 20),
      ...list,
      lesson(1, { outcome: 'fix', at: '2026-10-16T09:00:00.000Z' }),
    ]);
    const { kept, refused } = checkProposals(offered, lessonFactsOf(state), 3);
    return { kept: kept.map(({ id }) => id), refused: refused.map(({ id }) => id) };
  };
  const list = answeredList('20-1', 1, [...offered, rule('other', 3)], [3]);

  it('is offered again once the person said it anew, and no other is', () => {
    assert.deepEqual(checked(list), { kept: ['cents'], refused: ['rates'] });
  });

  it('stays left out when the log holds no attempt that asked the list', () => {
    const unasked = list.filter(
      ({ type }) => !type.startsWith('step.') && type !== 'input.received',
    );

    assert.deepEqual(checked(unasked), { kept: [], refused: ['cents', 'rates'] });
  });
});

describe('a problem sent back with a note', () => {
  it('says whether its case was run or only read', () => {
    const batchId = 'b1';
    const store = openSqliteEventStore(':memory:');
    const problems = [
      reviewProblem(),
      reviewProblem({ number: 2, checked: 'run', command: 'node price.js' }),
    ];
    const end = { changed: [], read: [], items: [], files: [], runs: [], notDone: [], rules: [] };
    append(store, [
      ...openedOnTap(batchId),
      eventBuilders['pull_request.review_asked']({ batchId, pullRequest: fixPullRequest }),
      eventBuilders['pull_request.review_started']({ batchId }),
      eventBuilders['pull_request.review_ended']({
        batchId,
        end: { kind: 'done', ...end, problems },
      }),
    ]);
    const log = createCommandLog({ store, recipes: sendBackRecipes() });
    const note = { batchId, pullRequest: fixPullRequest, note: 'Mend these.' };
    const who = { by: 'ada', via: 'terminal' as const };

    const decision = log.issue(
      { kind: 'send-back', ...note, ...who, points: [1, 2] },
      new Date('2026-10-16T09:00:00.000Z'),
    );

    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    const bodies = log.state().batches.get(batchId)?.reviewsKept?.[fixPullRequest];
    const [read = '', run = ''] = bodies?.[0]?.comments.map(({ body }) => body) ?? [];
    assert.match(read, /\nNot said to be run\.$/);
    assert.match(run, /\nRun: node price\.js$/);
  });

  it('is said once when its number is named twice', () => {
    const batchId = 'b1';
    const store = openSqliteEventStore(':memory:');
    const end = { changed: [], read: [], items: [], files: [], runs: [], notDone: [], rules: [] };
    append(store, [
      ...openedOnTap(batchId),
      eventBuilders['pull_request.review_asked']({ batchId, pullRequest: fixPullRequest }),
      eventBuilders['pull_request.review_started']({ batchId }),
      eventBuilders['pull_request.review_ended']({
        batchId,
        end: { kind: 'done', ...end, problems: [reviewProblem({ number: 1 })] },
      }),
    ]);
    const log = createCommandLog({ store, recipes: sendBackRecipes() });
    const note = { batchId, pullRequest: fixPullRequest, note: 'Mend it.' };
    const who = { by: 'ada', via: 'terminal' as const };

    const decision = log.issue(
      { kind: 'send-back', ...note, ...who, points: [1, 1] },
      new Date('2026-10-16T09:00:00.000Z'),
    );

    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    const kept = log.state().batches.get(batchId)?.reviewsKept?.[fixPullRequest];
    assert.equal(kept?.[0]?.comments.length, 1);
  });

  it("has no GitHub comment id, while a comment of a GitHub review's has its own", () => {
    const comment = { path: 'src/price.js', line: 8, body: 'Count in cents' };

    const remarks = remarksOf([
      { id: 1, by: 'ada', body: '', comments: [{ id: 1, ...comment }], via: 'terminal' },
      { id: 77, by: 'ann', body: '', comments: [{ id: 5001, ...comment }] },
    ]);

    assert.deepEqual(
      remarks.map(({ review, commentId }) => [review, commentId]),
      [
        [1, undefined],
        [77, 5001],
      ],
    );
  });
});

describe('the read for the pull requests reviews missed', () => {
  const since = '2026-10-01T00:00:00.000Z';
  /** A page of ten issues from `first` on, each updated at `updated`. */
  const page = (first: number, updated: (at: number) => string) => ({
    status: 200,
    body: Array.from({ length: 10 }, (_, at) => ({
      number: first + at,
      user: { login: 'ann' },
      body: '',
      created_at: since,
      updated_at: updated(at),
    })),
  });
  const last = { status: 200, body: [] };
  /** What the reader finds over `answers`, and the `since` and `page` of each request it made. */
  const reading = async (answers: Parameters<typeof fakeFetch>[0]) => {
    const { fetch, requests } = fakeFetch(answers);
    const reads = createGitHubReads(createGitHubClient({ exec: ghOver(fetch).exec }));
    const found = await githubMissReader(reads).updated('acme/web', since);
    const asked = requests.map(({ url }) => {
      const query = new URL(url).searchParams;
      return `${query.get('since')} ${query.get('page')}`;
    });
    return { found: found.map(({ number }) => number), asked };
  };

  it('asks a next page from the last update read, so an edit between two pages skips none', async () => {
    const { found, asked } = await reading([
      page(1, (at) => `2026-10-02T00:00:0${at}Z`),
      { status: 200, body: page(11, () => '2026-10-03T00:00:00Z').body.slice(0, 1) },
    ]);

    assert.deepEqual(asked, [`${since} 1`, '2026-10-02T00:00:08.000Z 1']);
    assert.equal(found.at(-1), 11);
  });

  it('goes on by page number when a whole page was updated within one second', async () => {
    const second = () => '2026-10-02T00:00:05Z';

    const { asked } = await reading([page(1, second), page(11, second), last]);

    const from = '2026-10-02T00:00:04.000Z';
    assert.deepEqual(asked, [`${since} 1`, `${from} 1`, `${from} 2`]);
  });

  it('starts the page number again once the time moves on past a full second', async () => {
    const second = () => '2026-10-02T00:00:05Z';

    const { asked } = await reading([
      page(1, second),
      page(11, second),
      page(21, () => '2026-10-03T00:00:00Z'),
      last,
    ]);

    assert.equal(asked.at(-1), '2026-10-02T23:59:59.000Z 1');
  });

  it('reads ten pages of a repository at most in one pass', async () => {
    const full = Array.from({ length: 11 }, (_, at) =>
      page(at * 10 + 1, () => `2026-10-${String(at + 2).padStart(2, '0')}T00:00:00Z`),
    );

    const { asked } = await reading([...full, last]);

    assert.equal(asked.length, 10);
  });

  const created = '2026-10-15T12:00:00.000Z';
  const pullOf = (number: number) => `https://github.com/acme/web/pull/${number}`;
  /**
   * The issues one pass records as misses, and from when it asks, where the reviews of web#1 and
   * web#2 ended at `created` and an hour later and `found` was read of the Brewery's issues.
   */
  const recording = async (found: { number: number; author?: string; created?: string }[]) => {
    const store = openSqliteEventStore(':memory:');
    const reviews = [
      ...oneReview([], { pullRequest: pullOf(1) }),
      ...oneReview([], { review: 2, pullRequest: pullOf(2) }),
    ];
    let ended = 0;
    append(store, [
      ...reviewedBatch([]).slice(0, 2),
      ...reviews.map((event) =>
        event.type === 'pull_request.review_ended'
          ? { ...event, at: ended++ === 0 ? created : '2026-10-15T13:00:00.000Z' }
          : event,
      ),
    ]);
    const log = createCommandLog({ store, recipes: sendBackRecipes() });
    const since: string[] = [];
    await recordMisses(
      {
        log,
        reader: {
          updated: async (_repo, from) => {
            since.push(from);
            return found.map((issue) => ({
              author: 'ann',
              created: '2026-10-16T00:00:00.000Z',
              updated: '2026-10-16T00:00:00.000Z',
              body: 'Missed in acme/web#1',
              ...issue,
            }));
          },
        },
        repos: ['acme/brewery'],
        users: ['ann'],
        cursors: new Map(),
        clock: () => new Date('2026-10-17T00:00:00.000Z'),
        failed: (what) => assert.fail(what),
      },
      new AbortController().signal,
    );
    const misses = log.state().batches.get('12-1')?.misses ?? [];
    return { since, missed: misses.map(({ issue }) => issue) };
  };

  it('reads first from when the oldest review finished', async () => {
    assert.deepEqual((await recording([])).since, [created]);
  });

  it('takes an issue for a miss only when it was opened after the review finished', async () => {
    const { missed } = await recording([
      { number: 40, created },
      { number: 41, created: '2026-10-15T12:00:00.001Z' },
    ]);

    assert.deepEqual(missed, [41]);
  });

  it('counts a miss of someone in users whose login GitHub writes in another case', async () => {
    assert.deepEqual((await recording([{ number: 40, author: 'Ann' }])).missed, [40]);
  });

  it('goes back 90 days at most for a first read, however old the first review is', async () => {
    const store = openSqliteEventStore(':memory:');
    append(store, reviewedBatch([]));
    const asked: string[] = [];

    await recordMisses(
      {
        log: createCommandLog({ store, recipes: sendBackRecipes() }),
        reader: {
          updated: async (_repo, from) => {
            asked.push(from);
            return [];
          },
        },
        repos: ['acme/web'],
        users: ['ann'],
        cursors: new Map(),
        clock: () => new Date('2027-06-01T00:00:00.000Z'),
        failed: (what) => assert.fail(what),
      },
      new AbortController().signal,
    );

    assert.deepEqual(asked, ['2027-03-03T00:00:00.000Z']);
  });
});
