// What every GitHub caller does with a repository it names and an answer it gets: the repository
// checked before it becomes part of a URL, an answer checked against the fields it uses, and a
// refusal named by its status and GitHub's message, never by a credential.

import { claimRef } from '../engine/issue-claims.ts';
import { Repo } from '../schemas/events.ts';
import { GitHubError, type GitHubIssue } from '../schemas/github.ts';
import type { z } from '../schemas/zod.ts';
import type { GitHubAnswer } from './client.ts';

/** `owner/name` as path segments; checked first, since it becomes part of a URL. */
export const repoPath = (repo: string): string => {
  if (!Repo.safeParse(repo).success)
    throw new Error(`The repository must be owner/name, got ${repo}`);
  return repo.split('/').map(encodeURIComponent).join('/');
};

/** The API path of the issue, checked before it becomes part of a URL. */
export const issuePath = (repo: string, issue: number): string => {
  claimRef(issue);
  return `/repos/${repoPath(repo)}/issues/${issue}`;
};

/** `comment`, checked before it becomes part of a URL. */
export const checkedCommentId = (comment: number): number => {
  if (!Number.isSafeInteger(comment) || comment < 1) {
    throw new Error(`A comment id must be a positive integer, got ${comment}`);
  }
  return comment;
};

/** `answer` when its status is `status`, else the refusal naming `what`. */
export const expect = (answer: GitHubAnswer, status: number, what: string): GitHubAnswer => {
  if (answer.status !== status) throw refused(answer.status, answer.body, what);
  return answer;
};

/** `body` as `schema` says it is, or an error that names `what`. */
export const checked = <T>(schema: z.ZodType<T>, body: unknown, what: string): T => {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new Error(`GitHub's answer to ${what} is not what it should be`);
  return parsed.data;
};

/** The data of a GraphQL answer to `what`, or an error that names each error it carries. */
export const graphqlData = (
  answer: { data: unknown; errors: readonly { message: string }[] },
  what: string,
): unknown => {
  if (answer.errors.length > 0) {
    throw new Error(
      `GitHub refused ${what}: ${answer.errors.map(({ message }) => message).join('; ')}`,
    );
  }
  return answer.data;
};

/** The `owner/name` an issue's `repository_url` names, or an error that names `what`. */
export const repoOfUrl = (url: string, what: string): string => {
  const named = Repo.safeParse(/\/repos\/([^/]+\/[^/]+)$/.exec(url)?.[1]);
  if (!named.success) throw new Error(`GitHub's answer to ${what} is not what it should be`);
  return named.data;
};

/** The names of an issue's labels, which GitHub gives as names or as objects. */
export const labelNames = (labels: z.infer<typeof GitHubIssue>['labels']): string[] =>
  labels.map((label) => (typeof label === 'string' ? label : label.name));

/** The logins of an issue's assignees, none when GitHub gives null. */
export const assigneeLogins = (assignees: z.infer<typeof GitHubIssue>['assignees']): string[] =>
  (assignees ?? []).map(({ login }) => login);

/**
 * Whether an answer says a person deleted the issue: GitHub answers 410 for that, and also for every
 * issue of a repository that turned issues off, which is no deletion.
 */
export const saysDeleted = (status: number, body: unknown): boolean => {
  const parsed = GitHubError.safeParse(body);
  return status === 410 && parsed.success && /\bdeleted\b/i.test(parsed.data.message);
};

/** An answer a read did not expect, and whether it says a person deleted the issue. */
export class GitHubRefusal extends Error {
  readonly deleted: boolean;
  /** The answer's status, when the refusal is of one. */
  readonly status: number | undefined;
  constructor(message: string, deleted: boolean, status?: number) {
    super(message);
    this.deleted = deleted;
    this.status = status;
  }
}

/**
 * The error for an answer `what` did not expect: its status, and GitHub's message when it has one.
 */
export const refused = (status: number, body: unknown, what: string): GitHubRefusal => {
  const parsed = GitHubError.safeParse(body);
  const said = parsed.success ? `: ${parsed.data.message}` : '';
  return new GitHubRefusal(
    `GitHub answered ${status} to ${what}${said}`,
    saysDeleted(status, body),
    status,
  );
};
