// What a send-back note does beside its round: public texts name gh's login for who typed it, never
// the terminal's user name, and a note sent while a pass reads GitHub's reviews is kept. The command
// log is the real one on a store in memory and the code host is a fake: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { recordReviews } from '../../src/engine/pr-reviews.ts';
import { reviewReplyEffects } from '../../src/engine/review-reply.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import {
  type AskedReview,
  type Event,
  SEND_BACK_IDS,
  type Surface,
} from '../../src/schemas/events.ts';
import { answeredRound, doneWith, reviewRoute, reviewsRead } from '../helpers/answered-round.ts';
import { append } from '../helpers/barkeeper.ts';
import { recordedReviews, sendBackRecipes } from '../helpers/barkeeper-issues.ts';
import { fakeReviewThreads } from '../helpers/fake-review-threads.ts';
import { fixPullRequest, openedOnTap, secondHead } from '../helpers/open-pull-request.ts';

const now = new Date('2026-10-26T09:00:00.000Z');
/** The login gh uses; `ada` is the user name of the terminal the note was typed at. */
const login = 'octocat';

const note = (number: number, via: Surface): AskedReview => ({
  id: SEND_BACK_IDS + number,
  by: 'ada',
  body: `Note ${number}`,
  comments: [],
  via,
});

/** The batch whose first note sent it back, on tap again once its brewer answered. */
const noted = (via: Surface): Event[] => [
  ...openedOnTap(),
  reviewsRead([note(1, via)]),
  ...answeredRound(
    reviewRoute([SEND_BACK_IDS + 1]),
    doneWith([{ disposition: 'fixed' }]),
    secondHead,
  ),
];

describe('who a public text names for a send-back note', () => {
  const replyTo = async (via: Surface): Promise<string> => {
    const posted: string[] = [];
    const host = {
      find: async () => undefined,
      create: async (_repo: string, _number: number, body: string) => posted.push(body),
    };
    const replies = reviewReplyEffects({ host, threads: fakeReviewThreads().host, login });
    for (const key of replies.due(fold(noted(via)), 'b1')) {
      await replies.target.apply(effectKey.encode(key));
    }
    return posted.join('\n');
  };

  it("is gh's login in the reply on the pull request", async () => {
    const typed = await replyTo('once');
    assert.match(typed, /send-back note 1 by octocat, typed by the Barkeeper:/);
    assert.doesNotMatch(typed, /\bada\b/);

    const own = await replyTo('terminal');
    assert.match(own, /send-back note 1 by octocat:/);
    assert.doesNotMatch(own, /\bada\b/);
  });

  it("is gh's login in the status comment of a batch Stuck on the note", () => {
    const store = openSqliteEventStore(':memory:');
    append(store, noted('terminal'));
    const log = createCommandLog({ store, recipes: sendBackRecipes(undefined, 1) });
    const sent = log.issue(
      {
        kind: 'send-back',
        batchId: 'b1',
        pullRequest: fixPullRequest,
        note: 'Again.',
        by: 'ada',
        via: 'terminal',
      },
      now,
    );
    assert.equal(sent.kind, 'accepted', JSON.stringify(sent));
    const back = log.issue(
      {
        kind: 'fix_pull_request',
        batchId: 'b1',
        pullRequest: fixPullRequest,
        head: secondHead,
        cause: { kind: 'review', reviews: [SEND_BACK_IDS + 2] },
      },
      now,
    );
    assert.equal(back.kind, 'accepted', JSON.stringify(back));
    const batch = log.state().batches.get('b1') ?? assert.fail('no batch b1');

    const comment = renderStatus(batch, undefined, { login });

    assert.match(comment, /send-back note 2 by octocat/);
    assert.doesNotMatch(comment, /\bada\b/);
  });
});

describe('a note sent back while a pass reads the reviews', () => {
  it("is kept in the record the pass writes, ahead of GitHub's", async () => {
    const store = openSqliteEventStore(':memory:');
    append(store, openedOnTap());
    const recipes = sendBackRecipes();
    // Another process's log on the same store, as a command in a terminal is.
    const terminal = createCommandLog({ store, recipes });

    await recordReviews(
      {
        log: createCommandLog({ store, recipes }),
        reader: {
          reviews: async () => {
            const command = { batchId: 'b1', pullRequest: fixPullRequest, note: 'Mine.' };
            const by = { by: 'ada', via: 'terminal' as const };
            assert.equal(
              terminal.issue({ kind: 'send-back', ...command, ...by }, now).kind,
              'accepted',
            );
            return [{ id: 81, by: 'alice', state: 'CHANGES_REQUESTED', body: 'Theirs.' }];
          },
          comments: async () => ({ comments: [] }),
        },
        clock: () => now,
        users: ['alice'],
        self: 'foedrum-bot',
        failed: (what, error) => assert.fail(`${what}: ${String(error)}`),
      },
      new AbortController().signal,
    );

    assert.deepEqual(
      recordedReviews(store)?.reviews.map(({ body }) => body),
      ['Mine.', 'Theirs.'],
    );
  });
});
