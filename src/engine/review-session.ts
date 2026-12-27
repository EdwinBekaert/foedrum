// The seam a review of a pull request runs behind: serve asks it for one review of a head, and it
// answers with what the session recorded and the stream of what the session did.

import type { ReviewPromptInput } from '../brewers/review-session.ts';

export interface ReviewRequest {
  /** The texts serve read of the order and its pull request, which reach the session as data. */
  inputs: ReviewPromptInput;
  batchId: string;
  pullRequest: string;
  head: string;
  /** The files to review; every changed file without it. */
  files?: readonly string[];
}

/** What the session says it did; only what its events show is taken as shown. */
export interface ReviewRecord {
  items: readonly { item: string; found: string }[];
  files: readonly { path: string; read: boolean; why?: string }[];
  runs: readonly { command: string; result: string }[];
  problems: readonly {
    number: number;
    path: string;
    line?: number;
    what: string;
    evidence: string;
  }[];
  notDone: readonly { what: string; why: string }[];
  /** Per changed rule the command run on main and on the branch; none when no rule changed. */
  rules: readonly { rule: string; main: string; branch: string }[];
}

export type ReviewResult =
  | {
      kind: 'done';
      /** The files the pull request changes, as Foedrum read them. */
      changed: readonly string[];
      record: ReviewRecord;
      /** The session's `stream-json` output, its working copy named by its `init` line. */
      stream: string;
    }
  | { kind: 'failed'; reason: string };

export type ReviewSession = (request: ReviewRequest, signal: AbortSignal) => Promise<ReviewResult>;
