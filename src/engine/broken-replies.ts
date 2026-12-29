// A reply on the Brewery issue that answers the question about a repository's broken files
// (docs/design/humans/commands.md). Only an unedited comment of a user of the Brewery that is the
// command alone, made after the question, is taken; no other text of a comment is used.

import { BROKEN_QUESTION } from './broken-project.ts';
import { breweryIssueOf } from './claim-order-of.ts';
import type { CommandLog } from './command-log.ts';

export interface IssueReply {
  /** GitHub's id of the comment, which rises with each new one. */
  id: number;
  /** The login of its author; undefined for one GitHub no longer names. */
  by: string | undefined;
  created: string;
  updated: string;
  body: string;
}

/** Reads the comments of `repo#issue`, oldest first. */
export type IssueReplies = (
  repo: string,
  issue: number,
  signal?: AbortSignal,
) => Promise<readonly IssueReply[]>;

const REPLY = /^\/foedrum answer (again|replace|cancel)$/;

interface ReplyPass {
  log: Pick<CommandLog, 'state' | 'issue'>;
  replies: IssueReplies;
  brewery: string;
  users: readonly string[];
  clock: () => Date;
  failed: (what: string, error: unknown) => void;
  /** Told why a reply of a user's was not taken. */
  refused: (batchId: string, reason: string) => void;
}

/** Answers each open question about broken files with the first reply its issue has for it. */
export async function recordReplies(pass: ReplyPass, signal: AbortSignal): Promise<void> {
  const { log, replies, brewery, users, clock, failed, refused } = pass;
  const known = new Set(users.map((user) => user.toLowerCase()));
  for (const batch of log.state().batches.values()) {
    const { lane } = batch;
    if (lane.kind !== 'stuck' || lane.reason.kind !== 'broken_project') continue;
    const issue = breweryIssueOf(log.state(), batch);
    if (issue === undefined) continue;
    let comments: readonly IssueReply[];
    try {
      comments = await replies(brewery, issue, signal);
    } catch (error) {
      failed(`reading the replies on ${brewery}#${issue}`, error);
      continue;
    }
    if (signal.aborted) return;
    const askedAt = Date.parse(lane.reason.askedAt);
    for (const { id, by, created, updated, body } of comments) {
      const word = REPLY.exec(body.trim())?.[1];
      if (word === undefined || by === undefined || !known.has(by.toLowerCase())) continue;
      // Who edited a comment may be another than its author, so an edited one says nothing; one
      // from before the question was asked answered an earlier one, or none.
      if (updated !== created || Date.parse(created) <= askedAt) continue;
      // A reply that already answered is not read as the answer to the question asked after it.
      if (id <= (batch.reply ?? 0)) continue;
      const answers = [{ q: BROKEN_QUESTION, answer: word }];
      const command = { kind: 'answer', batchId: batch.id, by, via: 'comment', answers } as const;
      const decision = log.issue({ ...command, reply: id }, clock());
      if (decision.kind === 'accepted') break;
      refused(batch.id, `the reply of ${by} was not taken: ${decision.reason}`);
    }
  }
}
