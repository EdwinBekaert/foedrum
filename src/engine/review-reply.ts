// The reply Foedrum posts on a pull request once a review round is done: each
// remark of the reviews that sent the batch back, with the disposition its brewer gave it and why.
// One summary comment through the ledger per round, `[batch, step, attempt, "reply"]`, and one reply
// in the thread of each line remark answered, which also resolves the thread of a fixed one
// (docs/design/intake/open-pull-requests.md).

import { findSecrets, type IsCommit } from '../formats/secrets.ts';
import { pullRequestOf, reviewName } from '../schemas/events.ts';
import type { Disposition } from '../schemas/out-doc.ts';
import { type EffectKey, PushResult } from '../schemas/store.ts';
import { commentId, effectMarker, type MarkedComment, markedComment } from './claim-effects.ts';
import type { DriverEffects } from './driver.ts';
import { effectKey } from './effect-key.ts';
import { type Batch, type PathAttempt, type State, unendedPullRequests } from './fold.ts';
import type { MergeBriefHost } from './merge-brief-post.ts';
import { withoutSecrets } from './out-doc-text.ts';
import { knownCommits, recordedPushes, unlinked } from './pull-request.ts';
import { type ReviewAnswer, reviewAnswers } from './review-remarks.ts';
import { plain, reviewer } from './status-comment.ts';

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
  /** The GitHub login gh uses, which the reply names for who typed a send-back note. */
  login?: string;
}

/** How much of a brewer's why is read for secrets: what `plain` shows, and room past it. */
const scanned = 1_000;

/**
 * The longest reply text: GitHub refuses a comment body past 65,536 characters, and the rest is
 * room for the marker and the line that counts the remarks left out.
 */
const MOST_TEXT = 65_536 - 1_000;

/** A reply that is due: where it goes, and its text. */
interface DueReply {
  repo: string;
  number: number;
  text: string;
}

/** A reply in the thread that review comment `comment` starts, and whether it resolves the thread. */
interface DueThreadReply extends DueReply {
  comment: number;
  resolves: boolean;
}

/**
 * The commit the push of the round at place `at` of the path recorded: pushes are numbered by round,
 * and a round is one past the attempts routed back from the pull request up to this one.
 */
const pushedBy = (
  state: State,
  batch: Batch,
  path: readonly PathAttempt[],
  at: number,
): string | undefined => {
  const routedBack = path
    .slice(0, at + 1)
    .filter(
      ({ stepId, attempt }) =>
        batch.steps.get(stepId)?.attempts.get(attempt)?.route?.why === 'pull_request',
    ).length;
  const push = PushResult.safeParse(recordedPushes(state, batch.id)[routedBack]);
  return push.success ? push.data.commit : undefined;
};

/** The reply in a thread: a remark's disposition and why, and for a fixed one the commit that fixed it. */
const threadText = (disposition: Disposition, commit: string | undefined, isCommit: IsCommit) =>
  `${said(disposition, isCommit)}${disposition.disposition === 'fixed' && commit !== undefined ? ` in ${commit.slice(0, 7)}` : ''}`;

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

/** A disposition and its why as one line. */
const said = (disposition: Disposition, isCommit: IsCommit): string =>
  `${disposition.disposition}${disposition.why === undefined ? '' : `: ${told(disposition.why, isCommit)}`}`;

/** The text of the reply to one review round: each remark at its place, with its answer. */
const replyText = (
  { reviews, remarks }: Pick<ReviewAnswer, 'reviews' | 'remarks'>,
  isCommit: IsCommit,
  login: string | undefined,
): string => {
  const names = reviews
    .map((review) => `${reviewName(review.id)} by ${reviewer(review, login)}`)
    .join(', ');
  const lines = remarks.map(({ remark, disposition }) => {
    const where =
      remark.file === undefined
        ? 'the change as a whole'
        : plain(`${remark.file}${remark.line === undefined ? '' : `:${remark.line}`}`);
    return `- ${where}: ${disposition === undefined ? 'open' : said(disposition, isCommit)}`;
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

/**
 * The replies of each review round that is done, for the driver: the summary comment of the round,
 * `reply`, and one reply in the thread of each remark a brewer answered, `thread.<comment id>`, which
 * resolves the thread of a fixed one. Each is due once and found again after a kill.
 */
export const reviewReplyEffects = (options: ReviewReplyEffectsOptions): DriverEffects => {
  const { host, threads, login } = options;
  // The reply behind each key `due` gave; the driver asks `due` before it applies a key.
  const replies = new Map<string, DueReply>();
  const threadReplies = new Map<string, DueThreadReply>();
  const replyFor = (key: string): DueReply => {
    const due = replies.get(key);
    if (due === undefined) throw new Error(`No review reply ${key} is due`);
    return due;
  };
  /**
   * Where the thread of `due` stands: its result when nothing is left to do (gone, resolved by
   * someone, or replied in and left open), else the thread with work left.
   */
  const standing = async (
    key: string,
    { repo, number, comment, resolves }: DueThreadReply,
    signal?: AbortSignal,
  ): Promise<{ result: string } | { thread: ReviewThread }> => {
    const thread = await threads.find(repo, number, comment, effectMarker(key), signal);
    if (thread === 'gone') return { result: 'gone' };
    if (thread.resolved) return { result: 'resolved' };
    if (thread.reply !== undefined && !resolves) return { result: 'replied' };
    return { thread };
  };
  return {
    due: (state, batchId) => {
      const batch = state.batches.get(batchId);
      if (batch === undefined) return [];
      // The round is done once its push is: the batch is On tap again, its pull request open.
      const isCommit = knownCommits(state, batchId);
      const path = batch.path ?? [];
      return reviewAnswers(batch).flatMap((answer) => {
        const base = { batchId, stepId: answer.stepId, attempt: answer.attempt };
        if (!unendedPullRequests(batch).includes(answer.pullRequest)) return [];
        const { repo, number } = pullRequestOf(answer.pullRequest);
        const commit = pushedBy(state, batch, path, answer.at);
        const undone = (key: EffectKey): boolean => !state.effects.has(effectKey.encode(key));
        const summary = { ...base, effect: 'reply' };
        const summaryDue = undone(summary);
        if (summaryDue) {
          replies.set(effectKey.encode(summary), {
            repo,
            number,
            text: replyText(answer, isCommit, login),
          });
        }
        const inThreads = answer.remarks.flatMap(({ remark, disposition }) => {
          if (remark.commentId === undefined || disposition === undefined) return [];
          const key = { ...base, effect: `thread.${remark.commentId}` };
          if (!undone(key)) return [];
          threadReplies.set(effectKey.encode(key), {
            repo,
            number,
            comment: remark.commentId,
            text: threadText(disposition, commit, isCommit),
            resolves: disposition.disposition === 'fixed',
          });
          return [key];
        });
        return [...(summaryDue ? [summary] : []), ...inThreads];
      });
    },
    target: {
      find: async (key, signal) => {
        const inThread = threadReplies.get(key);
        if (inThread !== undefined) {
          const where = await standing(key, inThread, signal);
          return 'result' in where ? where : undefined;
        }
        const { repo, number } = replyFor(key);
        const found = await host.find(repo, number, effectMarker(key), signal);
        return found === undefined ? undefined : { result: commentId(found.id) };
      },
      apply: async (key, signal) => {
        const inThread = threadReplies.get(key);
        if (inThread !== undefined) {
          const where = await standing(key, inThread, signal);
          if ('result' in where) return where.result;
          const { repo, number, comment, text, resolves } = inThread;
          if (where.thread.reply === undefined) {
            const posted = await threads.reply(
              repo,
              number,
              comment,
              markedComment(text, key),
              signal,
            );
            if (posted === 'gone') return 'gone';
          }
          return resolves ? threads.resolve(repo, where.thread.id, signal) : 'replied';
        }
        const { repo, number, text } = replyFor(key);
        return commentId(await host.create(repo, number, markedComment(text, key), signal));
      },
    },
  };
};
