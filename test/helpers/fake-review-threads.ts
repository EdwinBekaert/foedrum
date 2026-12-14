// A fake of the review threads of a pull request on the code host: each thread starts at a review
// comment, and the fake keeps what the Brewery replied in it and whether it is resolved. A thread
// nobody described is there, unresolved, with no reply. No network.

import type { ReviewThreads } from '../../src/engine/review-reply.ts';

/** A thread of the fake: its node id, whether a person resolved it, and the replies made in it. */
export interface FakeThread {
  id: string;
  resolved: boolean;
  replies: { id: number; body: string }[];
}

export interface FakeThreadsOptions {
  /** The review comments whose thread a person deleted. */
  deleted?: readonly number[];
  /** The review comments whose thread is deleted between the Brewery finding it and replying. */
  deletedBeforeReply?: readonly number[];
  /** The review comments whose thread is deleted between the Brewery replying and resolving it. */
  deletedBeforeResolve?: readonly number[];
}

/** What a run of effects asked of the fake, in order: `reply <comment>` and `resolve <node id>`. */
export const fakeReviewThreads = (
  described: Readonly<Record<number, Partial<FakeThread>>> = {},
  options: FakeThreadsOptions = {},
) => {
  const threads = new Map<number, FakeThread>();
  const log: string[] = [];
  const finds: { comment: number; end: string }[] = [];
  const replies: { comment: number; body: string }[] = [];
  const resolved: string[] = [];
  const deleted = new Set(options.deleted ?? []);
  const deletedBeforeReply = new Set(options.deletedBeforeReply ?? []);
  const deletedBeforeResolve = new Set(options.deletedBeforeResolve ?? []);
  // Where the driver is killed: right after a reply landed, or right after a thread was resolved.
  let killAt: 'after-reply' | 'after-resolve' | undefined;
  const threadOf = (comment: number): FakeThread => {
    const found = threads.get(comment);
    if (found !== undefined) return found;
    const made = { id: `PRT_${comment}`, resolved: false, replies: [], ...described[comment] };
    threads.set(comment, made);
    return made;
  };
  const commentOf = (id: string): number => Number(id.replace('PRT_', ''));
  let next = 900;
  const host: ReviewThreads = {
    find: async (_repo, _number, comment, end) => {
      finds.push({ comment, end });
      if (deleted.has(comment)) return 'gone';
      const thread = threadOf(comment);
      const reply = thread.replies.find(({ body }) => body.trimEnd().endsWith(end));
      return {
        id: thread.id,
        resolved: thread.resolved,
        ...(reply === undefined ? {} : { reply: reply.id }),
      };
    },
    reply: async (_repo, _number, comment, body) => {
      if (deleted.has(comment) || deletedBeforeReply.has(comment)) return 'gone';
      log.push(`reply ${comment}`);
      replies.push({ comment, body });
      next += 1;
      threadOf(comment).replies.push({ id: next, body });
      if (killAt === 'after-reply') throw new Error('killed');
      return next;
    },
    resolve: async (_repo, thread) => {
      const comment = commentOf(thread);
      if (deleted.has(comment) || deletedBeforeResolve.has(comment)) return 'gone';
      log.push(`resolve ${thread}`);
      resolved.push(thread);
      threadOf(comment).resolved = true;
      if (killAt === 'after-resolve') throw new Error('killed');
      return 'resolved';
    },
  };
  /** From now on the driver is killed at `point`: the call that reaches it lands, then throws `killed`. */
  const killDriverAt = (point: typeof killAt): void => {
    killAt = point;
  };
  return { host, threads, log, finds, replies, resolved, killDriverAt };
};
