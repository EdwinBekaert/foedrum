// The parts of a claimed issue the secret scan reads (docs/design/intake/target-issues.md): its title
// with its body by its opener, and each comment its brewers would read by its author, each with
// when it last changed.

import type { Batch } from '../engine/fold.ts';
import { approvedAt, type OrderCheckOptions } from '../engine/order-changes.ts';
import { type OrderPartText, orderPartsOf } from '../engine/order-secrets.ts';
import { GitHubOrderIssue } from '../schemas/github.ts';
import { GitHubRefusal } from './answers.ts';
import type { GitHubClient } from './client.ts';
import { githubOrderActivity } from './order-activity.ts';
import { readIssueAs } from './order-text.ts';
import type { GitHubReads } from './reads.ts';

/**
 * Reads the parts of `batch`'s claimed issue: the issue, its activity and its approval, from which
 * `orderPartsOf` makes the parts. An issue deleted since has none.
 */
export const githubOrderParts =
  (
    reads: GitHubReads,
    client: Pick<GitHubClient, 'graphql'>,
    { users, login, filterOf }: Pick<OrderCheckOptions, 'users' | 'login' | 'filterOf'>,
  ) =>
  async (batch: Batch, signal?: AbortSignal): Promise<OrderPartText[]> => {
    const { repo, issue } = batch;
    if (repo === undefined) return [];
    // The issue is read after its activity: an edit between the two reads then dates the text by
    // the activity's older time, so the next attempt scans the edit again.
    const read = async () => {
      const activity = await githubOrderActivity(reads, client)(repo, issue, signal);
      const found = await readIssueAs(reads, repo, { issue, repo }, GitHubOrderIssue, signal);
      return { activity, found };
    };
    const both = await read().catch((error: unknown) => {
      // A person deleted the issue, with its comments: a batch brews on.
      if (error instanceof GitHubRefusal && error.deleted) return undefined;
      throw error;
    });
    if (both === undefined) return [];
    const { activity, found } = both;
    return orderPartsOf(
      {
        title: found.title ?? '',
        body: found.body ?? '',
        opener: found.user?.login,
        created: found.created_at,
      },
      activity,
      approvedAt(batch, activity, filterOf(repo), users),
      login,
    );
  };
