// The order's text, untrusted: the body of the batch's issue and the comments that reach its
// brewers, its title and its labels (docs/design/recipes/how-a-brewer-runs.md).

import { type Approval, approves, isFoedrums, MAINTAINERS } from '../engine/order-changes.ts';
import { GitHubActivityComment, GitHubIssue, GitHubOrderComment } from '../schemas/github.ts';
import type { z } from '../schemas/zod.ts';
import { checked, GitHubRefusal, issuePath, labelNames, refused } from './answers.ts';
import { type GitHubReads, pageSize } from './reads.ts';

/** An order's issue: a Brewery issue, or a claimed issue of the target repository `repo`. */
export interface OrderIssue {
  issue: number;
  repo?: string;
  /**
   * For a claimed issue, its approval, null when it has none: its comments are those it approved,
   * whoever wrote them. Without it, a maintainer's by association.
   */
  approved?: Approval | null;
}

/** Reads an order's issue in its repository, or in `brewery` for a Brewery issue, as `schema` says it is. */
export const readIssueAs = async <T extends { number: number }>(
  reads: GitHubReads,
  brewery: string,
  { issue, repo = brewery }: OrderIssue,
  schema: z.ZodType<T>,
  signal?: AbortSignal,
): Promise<T> => {
  const what = `the issue ${repo}#${issue}`;
  const answer = await reads.get(issuePath(repo, issue), signal);
  if (answer.status !== 200) throw refused(answer.status, answer.body, what);
  const found = checked(schema, answer.body, what);
  if (found.number !== issue) throw new Error(`GitHub answered issue #${found.number} to ${what}`);
  return found;
};

const readIssue = (
  reads: GitHubReads,
  brewery: string,
  order: OrderIssue,
  signal?: AbortSignal,
): Promise<z.infer<typeof GitHubIssue>> => readIssueAs(reads, brewery, order, GitHubIssue, signal);

/** A comment on an order's issue that reaches its brewers, untrusted. */
export interface OrderComment {
  repo: string;
  issue: number;
  id: number;
  /** Its author's login; absent for an account that was deleted since. */
  by?: string;
  /** How its author stands to `repo`, as GitHub says. */
  association: string;
  /** When it was made. */
  at: string;
  text: string;
}

/**
 * Reads the comments on an order's issues that reach its brewers, each in its repository, or in
 * `brewery` for a Brewery issue, oldest first across them: on an issue with `approved`, every one
 * last changed when its approval approved it, whoever wrote it; on any other, its maintainers'.
 * Foedrum's own stay out: those it posted as `login`, and those a colleague's Foedrum posted as
 * one of `users`.
 */
export const githubOrderComments =
  (reads: GitHubReads, brewery: string, login: string, users: readonly string[] = []) =>
  async (issues: readonly OrderIssue[], signal?: AbortSignal): Promise<OrderComment[]> => {
    const found: OrderComment[] = [];
    for (const { issue, repo = brewery, approved } of issues) {
      const what = `the comments of ${repo}#${issue}`;
      const path = `${issuePath(repo, issue)}/comments?per_page=${pageSize}`;
      let items: unknown[];
      try {
        items = await reads.pages(path, what, signal);
      } catch (error) {
        // A person deleted the issue, with its comments: a batch brews on.
        if (error instanceof GitHubRefusal && error.deleted) continue;
        throw error;
      }
      for (const item of items) {
        const comment = checked(GitHubOrderComment, item, what);
        if (approved === undefined) {
          if (!MAINTAINERS.has(comment.author_association)) continue;
        } else {
          // Approved as it last changed: an edit after the approval asks the engineer first.
          const { updated_at } = checked(GitHubActivityComment, item, what);
          if (!approves(approved ?? undefined, updated_at)) continue;
        }
        // Foedrum posts as gh's login, which reads as a maintainer; a marker alone proves nothing,
        // since anyone can write one.
        const by = comment.user?.login;
        if ([login, ...users].some((own) => isFoedrums(by, comment.body, own))) continue;
        found.push({
          repo,
          issue,
          id: comment.id,
          ...(by === undefined ? {} : { by }),
          association: comment.author_association,
          at: comment.created_at,
          text: comment.body,
        });
      }
    }
    return found.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id - b.id);
  };

/** Reads the title of an order's issue in its repository, or in `brewery` for a Brewery issue. */
export const githubOrderTitle =
  (reads: GitHubReads, brewery: string) =>
  async (order: OrderIssue, signal?: AbortSignal): Promise<string> =>
    (await readIssue(reads, brewery, order, signal)).title ?? '';

/** Reads the body of an order's issue in its repository, or in `brewery` for a Brewery issue. */
export const githubOrderText =
  (reads: GitHubReads, brewery: string) =>
  async (order: OrderIssue, signal?: AbortSignal): Promise<string> =>
    (await readIssue(reads, brewery, order, signal)).body ?? '';

/**
 * Reads the label names of an order's issue in its repository, or in `brewery` for a Brewery
 * issue: `foedrum brew` routes by them as the intake does.
 */
export const githubOrderLabels =
  (reads: GitHubReads, brewery: string) =>
  async (order: OrderIssue, signal?: AbortSignal): Promise<string[]> =>
    labelNames((await readIssue(reads, brewery, order, signal)).labels);
