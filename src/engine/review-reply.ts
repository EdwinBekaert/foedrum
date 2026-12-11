// The reply Foedrum posts on a pull request once a review round is done: each
// remark of the reviews that sent the batch back, with the disposition its brewer gave it and why.
// One comment through the ledger per round, `[batch, step, attempt, "reply"]`.

import { findSecrets, type IsCommit } from '../formats/secrets.ts';
import { pullRequestOf } from '../schemas/events.ts';
import { commentId, effectMarker, type MarkedComment, markedComment } from './claim-effects.ts';
import type { DriverEffects } from './driver.ts';
import { effectKey } from './effect-key.ts';
import { unendedPullRequests } from './fold.ts';
import type { MergeBriefHost } from './merge-brief-post.ts';
import { withoutSecrets } from './out-doc-text.ts';
import { knownCommits, unlinked } from './pull-request.ts';
import { type ReviewAnswer, reviewAnswers } from './review-remarks.ts';
import { plain } from './status-comment.ts';

/** The code host side of a reply: the Brewery's own comments on a pull request. */
export type ReviewReplyHost = Pick<MergeBriefHost, 'find' | 'create'>;

/** A review thread on the code host: its node id, and whether it is resolved. */
export interface ReviewThread {
  id: string;
  resolved: boolean;
  /** The id of the Brewery's own reply in it whose body ends with the marker asked for. */
  reply?: number;
}

/**
 * The review threads of a pull request, each found by the id of the review comment that starts it.
 * `gone` is the answer for a comment or a thread that was deleted.
 */
export interface ReviewThreads {
  /** The thread that comment `comment` starts, with the Brewery's own reply whose body ends with `end`. */
  find(
    repo: string,
    number: number,
    comment: number,
    end: string,
    signal?: AbortSignal,
  ): Promise<ReviewThread | 'gone'>;
  /** Replies in the thread that comment `comment` starts; the reply's id. */
  reply(
    repo: string,
    number: number,
    comment: number,
    body: MarkedComment,
    signal?: AbortSignal,
  ): Promise<number | 'gone'>;
  /** Resolves the thread with the node id `thread`. */
  resolve(repo: string, thread: string, signal?: AbortSignal): Promise<'resolved' | 'gone'>;
}

export interface ReviewReplyEffectsOptions {
  host: ReviewReplyHost;
  threads: ReviewThreads;
}

/** How much of a brewer's why is read for secrets: what `plain` shows, and room past it. */
const scanned = 1_000;

/**
 * The longest reply text: GitHub refuses a comment body past 65,536 characters, and the rest is
 * room for the marker and the line that counts the remarks left out (ADR 1755).
 */
const MOST_TEXT = 65_536 - 1_000;

/** A reply that is due: where it goes, and its text. */
interface DueReply {
  repo: string;
  number: number;
  text: string;
}

/**
 * A brewer's `text` as one inert line: a word that looks like a secret is left out, the
 * rest is shown, so a why that quotes a token still says what it means; nothing that GitHub acts
 * on, no marker, mention or closing keyword.
 */
const told = (text: string, isCommit: IsCommit): string => {
  const words = text
    .slice(0, scanned)
    .split(/\s+/)
    .filter((word) => findSecrets(word, isCommit).length === 0);
  return plain(unlinked(withoutSecrets(words.join(' '), '', isCommit)));
};

/** The text of the reply to one review round: each remark at its place, with its answer. */
const replyText = (
  { reviews, remarks }: Pick<ReviewAnswer, 'reviews' | 'remarks'>,
  isCommit: IsCommit,
): string => {
  const names = reviews.map(({ id, by }) => `review ${id} by ${plain(by)}`).join(', ');
  const lines = remarks.map(({ remark, disposition }) => {
    const where =
      remark.file === undefined
        ? 'the change as a whole'
        : plain(`${remark.file}${remark.line === undefined ? '' : `:${remark.line}`}`);
    const said =
      disposition === undefined
        ? 'open'
        : `${disposition.disposition}${disposition.why === undefined ? '' : `: ${told(disposition.why, isCommit)}`}`;
    return `- ${where}: ${said}`;
  });
  const head = `Foedrum went through the remarks of ${names}:`;
  let room = MOST_TEXT - head.length;
  const shown = lines.filter((line) => {
    room -= line.length + 1;
    return room >= 0;
  });
  const left = lines.length - shown.length;
  return [head, '', ...shown, ...(left > 0 ? [`- and ${left} more remarks`] : [])].join('\n');
};

/** The reply of each review round that is done, for the driver: due once, found after a kill. */
export const reviewReplyEffects = (options: ReviewReplyEffectsOptions): DriverEffects => {
  const { host } = options;
  // The reply behind each key `due` gave; the driver asks `due` before it applies a key.
  const replies = new Map<string, DueReply>();
  const replyFor = (key: string): DueReply => {
    const due = replies.get(key);
    if (due === undefined) throw new Error(`No review reply ${key} is due`);
    return due;
  };
  return {
    due: (state, batchId) => {
      const batch = state.batches.get(batchId);
      if (batch === undefined) return [];
      // The round is done once its push is: the batch is On tap again, its pull request open.
      const isCommit = knownCommits(state, batchId);
      return reviewAnswers(batch).flatMap((answer) => {
        const key = { batchId, stepId: answer.stepId, attempt: answer.attempt, effect: 'reply' };
        if (!unendedPullRequests(batch).includes(answer.pullRequest)) return [];
        if (state.effects.has(effectKey.encode(key))) return [];
        const { repo, number } = pullRequestOf(answer.pullRequest);
        replies.set(effectKey.encode(key), { repo, number, text: replyText(answer, isCommit) });
        return [key];
      });
    },
    target: {
      find: async (key, signal) => {
        const { repo, number } = replyFor(key);
        const found = await host.find(repo, number, effectMarker(key), signal);
        return found === undefined ? undefined : { result: commentId(found.id) };
      },
      apply: async (key, signal) => {
        const { repo, number, text } = replyFor(key);
        return commentId(await host.create(repo, number, markedComment(text, key), signal));
      },
    },
  };
};
