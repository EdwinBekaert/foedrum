// The reply in the thread of each remark a review round answered (#1794, ADR 0432, ADR 0508): a
// remark answered `fixed` gets its disposition, why and the commit that fixed it, and its thread is
// resolved; a remark that stays open gets its disposition and why as one inert line, and its thread
// stays unresolved. Both go through the ledger, one effect per remark. The summary comment stays.
// The code host's comments and its review threads are fakes; each effect is driven as the driver
// does, found first, applied when it is not there.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectMarker } from '../../src/engine/claim-effects.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { remarksOf, reviewAnswers } from '../../src/engine/review-remarks.ts';
import { reviewReplyEffects } from '../../src/engine/review-reply.ts';
import { findSecrets } from '../../src/formats/secrets.ts';
import type { AskedReview, Event } from '../../src/schemas/events.ts';
import { MAX_DISPOSITION_WHY } from '../../src/schemas/out-doc.ts';
import {
  answeredRound,
  askedReview,
  doneWith,
  fileComment,
  lineComment,
  reviewRoundEvents,
  reviewRoute,
  reviewsRead,
} from '../helpers/answered-round.ts';
import { eventBuilders } from '../helpers/events.ts';
import { type FakeThreadsOptions, fakeReviewThreads } from '../helpers/fake-review-threads.ts';
import { reviewThenFindingsRound } from '../helpers/later-findings-round.ts';
import { firstHead, openedOnTap, secondHead } from '../helpers/open-pull-request.ts';

const fixedWhy = 'Renamed the flag in src/cli.ts:12';
const dismissedWhy = 'src/old.ts is the demo entry point, see the order’s third sentence';
const preExistingWhy = 'The naming was there before the change, see src/index.ts:3';

const bodyAnswer = { disposition: 'pre-existing', why: preExistingWhy };
const cliFixed = { file: 'src/cli.ts', line: 12, disposition: 'fixed', why: fixedWhy };
const oldDismissed = { file: 'src/old.ts', disposition: 'dismissed', why: dismissedWhy };
/** What a brewer wrote for the review's three remarks: its body, its line comment, its file comment. */
const answers = [bodyAnswer, cliFixed, oldDismissed];

/** A third comment of review 81, on a line of a file of its own. */
const newComment = { id: 503, path: 'src/new.ts', line: 7, body: 'Drop this.' };
const newFixed = { file: 'src/new.ts', line: 7, disposition: 'fixed', why: 'Dropped it' };
const threeComments: AskedReview = {
  ...askedReview,
  comments: [lineComment, fileComment, newComment],
};

/** The round of review 81 as `threeComments`, answered with `dispositions`, pushing `secondHead`. */
const threeRound = (dispositions: readonly unknown[]): Event[] => [
  ...openedOnTap(),
  reviewsRead([threeComments]),
  ...answeredRound(reviewRoute([81]), doneWith(dispositions), secondHead, 2),
];

/** The round of review 81, answered with `dispositions`, that pushed `secondHead`. */
const pushedRound = (dispositions: readonly unknown[]): Event[] => [
  ...openedOnTap(),
  reviewsRead(),
  ...answeredRound(reviewRoute([81]), doneWith(dispositions), secondHead, 2),
];

/** What the summary comment is posted with: a fake of the Brewery's own comments on the pull request. */
const fakeComments = () => {
  const posted: { repo: string; number: number; body: string }[] = [];
  return {
    posted,
    host: {
      find: async () => undefined,
      create: async (repo: string, number: number, body: string) => {
        posted.push({ repo, number, body });
        return 700 + posted.length;
      },
    },
  };
};

type FakeThreads = ReturnType<typeof fakeReviewThreads>;

/**
 * Drives every effect due for batch b1 on `events`, pass after pass until none is due: each is found
 * first, and applied only when it is not there, its result recorded as the ledger records it. A
 * driver that was killed loses what it had not recorded: a later `drive` of the same `events`.
 */
const drive = async (events: readonly Event[], threads: FakeThreads = fakeReviewThreads()) => {
  const comments = fakeComments();
  const effects = reviewReplyEffects({ host: comments.host, threads: threads.host });
  const recorded = [...events];
  const keys: string[] = [];
  for (let pass = 0; pass < 4; pass++) {
    const due = effects.due(fold(recorded), 'b1');
    if (due.length === 0) return { ...comments, threads, keys, recorded, effects };
    for (const key of due) {
      const text = effectKey.encode(key);
      const found = await effects.target.find(text);
      const result = found === undefined ? await effects.target.apply(text) : found.result;
      recorded.push(eventBuilders['effect.applied']({ key: text, result }));
      keys.push(text);
    }
  }
  assert.fail('effects are still due after four passes');
};

/** The text of a reply before its marker, and the marker on its last line. */
const partsOf = (body: string): { text: string; marker: string } => {
  const at = body.lastIndexOf('<!--');
  return { text: body.slice(0, at).trim(), marker: body.slice(at).trim() };
};

const replyIn = (threads: FakeThreads, comment: number): string => {
  const found = threads.replies.filter((reply) => reply.comment === comment);
  assert.equal(found.length, 1, `replies in the thread of comment ${comment}: ${found.length}`);
  return found[0]?.body ?? '';
};

describe('the comment id a remark keeps (#1794)', () => {
  it('keeps the id of the GitHub comment of each line remark, and none for a review body', () => {
    const remarks = remarksOf([askedReview]);
    assert.deepStrictEqual(
      remarks.map(({ file, commentId }) => [file, commentId]),
      [
        [undefined, undefined],
        ['src/cli.ts', 501],
        ['src/old.ts', 502],
      ],
    );
  });

  it('keeps the id of a comment that has no line', () => {
    const [, , onFile] = remarksOf([askedReview]);
    assert.equal(onFile?.line, undefined);
    assert.equal(onFile?.commentId, 502);
  });

  it('gives each remark of an answered round the id of its comment', () => {
    const batch = fold(pushedRound(answers)).batches.get('b1');
    assert.ok(batch);
    const [round] = reviewAnswers(batch);
    assert.deepStrictEqual(
      round?.remarks.map(({ remark }) => remark.commentId),
      [undefined, 501, 502],
    );
  });
});

describe('the reply in the thread of a remark answered fixed (#1794, ADR 0432)', () => {
  it('replies with its disposition, its why and the commit that fixed it, then resolves the thread', async () => {
    const { threads, posted, keys } = await drive(pushedRound(answers));
    const { text, marker } = partsOf(replyIn(threads, 501));
    assert.match(text, /fixed/);
    assert.ok(text.includes(fixedWhy), text);
    assert.ok(text.includes(secondHead.slice(0, 7)), text);
    assert.ok(
      !text.includes(firstHead.slice(0, 7)),
      'the commit that fixed it is the one the round pushed',
    );
    // Its marker is the key of an effect of the round, which `find` reads.
    assert.ok(keys.map(effectMarker).includes(marker), marker);
    assert.deepStrictEqual(threads.resolved, ['PRT_501']);
    assert.ok(threads.log.indexOf('reply 501') < threads.log.indexOf('resolve PRT_501'));
    // A thread reply is no comment of the pull request: only the summary is posted there.
    assert.equal(posted.length, 1);
  });

  it('looks for its reply in the thread by the marker of the key of its own effect', async () => {
    const { threads, keys } = await drive(pushedRound(answers));
    const markers = keys.map(effectMarker);
    assert.ok(threads.finds.length > 0);
    for (const { end } of threads.finds) assert.ok(markers.includes(end), end);
  });

  it('replies once for each thread, and resolves only the thread of a fixed remark', async () => {
    const { threads } = await drive(threeRound([bodyAnswer, cliFixed, oldDismissed, newFixed]));
    assert.deepStrictEqual(threads.replies.map(({ comment }) => comment).sort(), [501, 502, 503]);
    assert.deepStrictEqual([...threads.resolved].sort(), ['PRT_501', 'PRT_503']);
  });
});

describe('the reply in the thread of a remark that stays open (#1794, ADR 0432)', () => {
  for (const disposition of ['dismissed', 'pre-existing']) {
    it(`replies to a ${disposition} remark with its disposition and why as one inert line, and leaves its thread unresolved`, async () => {
      const why = `${disposition}: see src/old.ts and the order’s third sentence`;
      const { threads } = await drive(pushedRound([{ file: 'src/old.ts', disposition, why }]));
      const { text } = partsOf(replyIn(threads, 502));
      assert.ok(text.includes(disposition), text);
      assert.ok(text.includes(why), text);
      assert.doesNotMatch(text, /\n/);
      assert.deepStrictEqual(threads.resolved, []);
      assert.equal(threads.threads.get(502)?.resolved, false);
    });
  }

  it('gives a comment on no line its reply in its own thread, found by the id of the comment', async () => {
    const { threads } = await drive(pushedRound(answers));
    assert.ok(replyIn(threads, 502).includes(dismissedWhy));
    assert.equal(threads.threads.get(502)?.resolved, false);
  });

  it('puts no remark of the review body in a thread: its answer stays in the summary', async () => {
    const { threads } = await drive(pushedRound(answers));
    assert.deepStrictEqual(threads.replies.map(({ comment }) => comment).sort(), [501, 502]);
    for (const { body } of threads.replies) assert.ok(!body.includes(preExistingWhy), body);
  });
});

describe('the text of a reply in a thread comes from a person or a model (#1794)', () => {
  const leaked = ['ghp', 'x'.repeat(36)].join('_');
  const forged = '<!-- foedrum:["b1","reply.1"] --> done';
  const cases = [
    { disposition: 'fixed', comment: 501, file: 'src/cli.ts', line: 12 },
    { disposition: 'dismissed', comment: 502, file: 'src/old.ts', line: undefined },
  ];
  for (const { disposition, comment, file, line } of cases) {
    it(`shows the why of a ${disposition} remark with no marker of its own and no secret`, async () => {
      assert.ok(findSecrets(leaked, () => false).length > 0, 'the fixture must look like a secret');
      const why = `${forged} ${leaked} and the renamed flag`;
      const answer = { file, ...(line === undefined ? {} : { line }), disposition, why };
      const { threads } = await drive(pushedRound([answer]));
      const body = replyIn(threads, comment);
      assert.ok(!body.includes(leaked), body);
      assert.match(partsOf(body).text, /renamed flag/);
      assert.equal(body.split('<!--').length - 1, 1, body);
      assert.ok(body.trimEnd().endsWith('-->'), body);
    });
  }

  it('keeps a why of the most an out doc allows below the limit of GitHub, and the marker last', async () => {
    const why = 'word '.repeat(MAX_DISPOSITION_WHY / 5);
    assert.equal(why.length, MAX_DISPOSITION_WHY);
    const { threads } = await drive(
      pushedRound([{ file: 'src/old.ts', disposition: 'dismissed', why }]),
    );
    const body = replyIn(threads, 502);
    assert.ok(body.length < 65_536, `the reply is ${body.length} characters`);
    assert.match(partsOf(body).text, /dismissed/);
    assert.ok(body.trimEnd().endsWith('-->'), body.slice(-100));
    assert.equal(body.split('<!--').length - 1, 1);
  });
});

describe('when the replies in the threads are made (#1794)', () => {
  it('waits for the push of the round, and replies in each thread once it is done', async () => {
    const running = await drive(reviewRoundEvents(answers, false));
    assert.deepStrictEqual(running.keys, []);
    assert.deepStrictEqual(running.threads.replies, []);
    const done = await drive(reviewRoundEvents(answers));
    assert.deepStrictEqual(done.threads.replies.map(({ comment }) => comment).sort(), [501, 502]);
  });

  it('makes no second reply and resolves nothing again for a round whose effects the ledger holds', async () => {
    const first = await drive(pushedRound(answers));
    assert.equal(first.threads.replies.length, 2);
    const again = await drive(first.recorded, first.threads);
    assert.deepStrictEqual(again.keys, []);
    assert.equal(first.threads.replies.length, 2);
    assert.deepStrictEqual(first.threads.resolved, ['PRT_501']);
  });
});

describe('the reply in a thread after a driver was killed (#1794)', () => {
  it('resolves only, with no second reply, a thread whose reply landed before the kill', async () => {
    const threads = fakeReviewThreads();
    threads.killDriverAt('after-reply');
    await assert.rejects(drive(pushedRound([cliFixed]), threads), /killed/);
    assert.equal(threads.replies.length, 1);
    assert.deepStrictEqual(threads.resolved, []);
    threads.killDriverAt(undefined);
    await drive(pushedRound([cliFixed]), threads);
    assert.equal(threads.replies.length, 1);
    assert.deepStrictEqual(threads.resolved, ['PRT_501']);
  });

  it('does nothing more for a thread that was resolved before the kill', async () => {
    const threads = fakeReviewThreads();
    threads.killDriverAt('after-resolve');
    await assert.rejects(drive(pushedRound([cliFixed]), threads), /killed/);
    threads.killDriverAt(undefined);
    await drive(pushedRound([cliFixed]), threads);
    assert.equal(threads.replies.length, 1);
    assert.deepStrictEqual(threads.resolved, ['PRT_501']);
  });

  it('makes no second reply in the thread of a remark that stays open', async () => {
    const threads = fakeReviewThreads();
    threads.killDriverAt('after-reply');
    await assert.rejects(drive(pushedRound([oldDismissed]), threads), /killed/);
    threads.killDriverAt(undefined);
    await drive(pushedRound([oldDismissed]), threads);
    assert.equal(threads.replies.length, 1);
    assert.deepStrictEqual(threads.resolved, []);
  });
});

describe('a thread a person or a deletion already settled (#1794)', () => {
  const settled = [bodyAnswer, cliFixed, oldDismissed, newFixed];

  it('leaves a thread a person resolved as it is, fixed or not, and replies in the others', async () => {
    const threads = fakeReviewThreads({ 501: { resolved: true }, 502: { resolved: true } });
    await drive(threeRound(settled), threads);
    assert.deepStrictEqual(
      threads.replies.map(({ comment }) => comment),
      [503],
    );
    assert.deepStrictEqual(threads.resolved, ['PRT_503']);
  });

  const deletions: [string, FakeThreadsOptions][] = [
    ['a comment deleted before the reply is looked for', { deleted: [501] }],
    ['a thread deleted between finding it and replying', { deletedBeforeReply: [501] }],
    ['a thread deleted between replying and resolving it', { deletedBeforeResolve: [501] }],
  ];
  for (const [what, options] of deletions) {
    it(`ends the effect of ${what}, and the others and the summary still go out`, async () => {
      const threads = fakeReviewThreads({}, options);
      const { posted } = await drive(threeRound(settled), threads);
      assert.ok(threads.replies.some(({ comment }) => comment === 503));
      assert.ok(threads.resolved.includes('PRT_503'));
      assert.ok(threads.replies.some(({ comment }) => comment === 502));
      assert.equal(posted.length, 1);
      assert.match(posted[0]?.body ?? '', /src\/cli\.ts:12: fixed/);
    });
  }

  it('never resolves a thread the reply did not reach', async () => {
    const threads = fakeReviewThreads({}, { deletedBeforeReply: [501] });
    await drive(threeRound(settled), threads);
    assert.ok(!threads.resolved.includes('PRT_501'));
    assert.deepStrictEqual(threads.replies.map(({ comment }) => comment).sort(), [502, 503]);
  });
});

describe('the reply in a thread when a later round answered the remark again (#1794, ADR 0508)', () => {
  const contestedWhy = 'The Taster showed src/old.ts is imported by src/index.ts:3, so it stays';
  const fixedLater = 'Kept src/old.ts and renamed what src/index.ts:3 imports';

  it('gives a remark dismissed first and fixed later the fix in its thread, and resolves it', async () => {
    const { threads } = await drive(
      reviewThenFindingsRound(answers, [
        { file: 'src/old.ts', disposition: 'fixed', why: fixedLater },
      ]),
    );
    const body = replyIn(threads, 502);
    assert.ok(body.includes(fixedLater), body);
    assert.doesNotMatch(body, /dismissed/);
    assert.ok(!body.includes(dismissedWhy), body);
    assert.deepStrictEqual([...threads.resolved].sort(), ['PRT_501', 'PRT_502']);
  });

  it('gives a remark fixed first and dismissed later the dismissal in its thread, and leaves it unresolved', async () => {
    const { threads } = await drive(
      reviewThenFindingsRound(answers, [
        { file: 'src/cli.ts', line: 12, disposition: 'dismissed', why: contestedWhy },
      ]),
    );
    const body = replyIn(threads, 501);
    assert.ok(body.includes(contestedWhy), body);
    assert.doesNotMatch(partsOf(body).text, /fixed/);
    assert.deepStrictEqual(threads.resolved, []);
  });

  it('keeps the first answer in the thread of a remark the later round did not answer', async () => {
    const { threads } = await drive(
      reviewThenFindingsRound(answers, [
        { file: 'src/cli.ts', line: 12, disposition: 'fixed', why: 'Renamed it again' },
      ]),
    );
    const body = replyIn(threads, 502);
    assert.ok(body.includes(dismissedWhy), body);
    assert.match(partsOf(body).text, /dismissed/);
  });
});

describe('the replies in the threads of a round with more remarks than a record keeps (#1794)', () => {
  const fileOf = (review: number, at: number) => `src/r${review}/f${at}.ts`;
  /** A review of 30 comments, the most a record keeps, each at a file of its own with an id of its own. */
  const review = (id: number, more?: number): AskedReview => ({
    id,
    by: 'ada',
    commit: firstHead,
    body: '',
    comments: Array.from({ length: 30 }, (_, at) => ({
      id: id * 100 + at,
      path: fileOf(id, at),
      line: at + 1,
      body: 'Rename this.',
    })),
    ...(more === undefined ? {} : { more }),
  });
  const answerOf = (id: number, at: number, disposition: string) => ({
    file: fileOf(id, at),
    line: at + 1,
    disposition,
    why: `Judged ${disposition}`,
  });

  it('replies in the thread of each of the 30 comments a review keeps, and in none past them', async () => {
    const kept = review(81, 4);
    const events = [
      ...openedOnTap(),
      reviewsRead([kept]),
      ...answeredRound(
        reviewRoute([81]),
        doneWith(Array.from({ length: 30 }, (_, at) => answerOf(81, at, 'fixed'))),
        secondHead,
        2,
      ),
    ];
    const { threads } = await drive(events);
    assert.deepStrictEqual(
      threads.replies.map(({ comment }) => comment).sort((a, b) => a - b),
      kept.comments.map(({ id }) => id),
    );
    assert.equal(threads.resolved.length, 30);
  });

  it('replies only in the threads of the remarks a brewer answered, of 150 a round brings', async () => {
    const ids = [81, 82, 83, 84, 85];
    const answered = ids.flatMap((id) =>
      Array.from({ length: 30 }, (_, at) => answerOf(id, at, 'dismissed')).slice(0, 20),
    );
    const events = [
      ...openedOnTap(),
      reviewsRead(ids.map((id) => review(id))),
      ...answeredRound(reviewRoute(ids), doneWith(answered), secondHead, 2),
    ];
    const { threads } = await drive(events);
    assert.equal(threads.replies.length, 100);
    const replied = new Set(threads.replies.map(({ comment }) => comment));
    for (const id of ids) {
      for (let at = 0; at < 30; at++)
        assert.equal(replied.has(id * 100 + at), at < 20, `${id}/${at}`);
    }
    assert.deepStrictEqual(threads.resolved, []);
  });
});

describe('what stays as it is beside the replies in the threads (#1794)', () => {
  it('posts the summary comment with every remark, the review body’s too: regression test', async () => {
    const { posted } = await drive(pushedRound(answers));
    assert.equal(posted.length, 1);
    const lines = (posted[0]?.body ?? '').split('\n');
    assert.ok(
      lines.some((line) => line.startsWith('- the change as a whole: pre-existing')),
      lines.join('\n'),
    );
    assert.ok(
      lines.some((line) => line.startsWith('- src/cli.ts:12: fixed')),
      lines.join('\n'),
    );
    assert.ok(
      lines.some((line) => line.startsWith('- src/old.ts: dismissed')),
      lines.join('\n'),
    );
  });

  it('replies in no thread to a remark no disposition answered: regression test', async () => {
    const { threads } = await drive(pushedRound([]));
    assert.deepStrictEqual(threads.replies, []);
    assert.deepStrictEqual(threads.resolved, []);
    assert.deepStrictEqual(threads.log, []);
  });
});
