// The seam a small fix of a pull request runs behind: serve asks it for one change on a head, and it
// answers with the commit it made in the repository's clone, which is not pushed
// (docs/design/humans/commands.md).

import type { ReviewSettings } from './review-session.ts';

/** The step a fix's worktree and branch are named by; no recipe's step has its attempts. */
export const FIX_STEP = 'small-fix';

/** The attempt of try `time` of a batch's `fix`th fix: each try has a worktree of its own. */
export const fixAttempt = (fix: number, time: 1 | 2): number => 2 * (fix - 1) + time;

export interface FixRequest {
  /** Names the try's worktree; 1 without it. */
  attempt?: number;
  batchId: string;
  pullRequest: string;
  head: string;
  brewer: string;
  /** What was ordered, without the lines that look like a secret. */
  order: string;
  /** Why the change of the first try was refused, on the second. */
  refusedWhy?: string;
  /** The settings as they are when the try starts; without them, those serve started with. */
  settings?: ReviewSettings;
}

export type FixResult =
  /** `commit` sits on the request's head; `patch` is each commit it adds there, message and change. */
  | { kind: 'done'; commit: string; patch: string }
  | { kind: 'unchanged' }
  /** The gauger's test shows that the code is wrong. */
  | { kind: 'mistake'; mistake: string }
  | { kind: 'failed'; reason: string };

export type FixSession = (request: FixRequest, signal: AbortSignal) => Promise<FixResult>;
