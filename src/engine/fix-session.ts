// The seam a small fix of a pull request runs behind: serve asks it for one change on a head, and it
// answers with the commit it made in the repository's clone, which is not pushed
// (docs/design/humans/commands.md).

export interface FixRequest {
  batchId: string;
  pullRequest: string;
  head: string;
  brewer: string;
  /** What was ordered, without the lines that look like a secret. */
  order: string;
  /** Why the change of the first try was refused, on the second. */
  refusedWhy?: string;
}

export type FixResult =
  /** `commit` sits on the request's head; `patch` is the change it makes there. */
  | { kind: 'done'; commit: string; patch: string }
  | { kind: 'unchanged' }
  /** The gauger's test shows that the code is wrong. */
  | { kind: 'mistake'; mistake: string }
  | { kind: 'failed'; reason: string };

export type FixSession = (request: FixRequest, signal: AbortSignal) => Promise<FixResult>;
