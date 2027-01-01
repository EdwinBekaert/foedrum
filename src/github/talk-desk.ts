// What a discussion, `foedrum not-now` and the Barkeeper's start text read and write of tickets on
// GitHub, through gh's own login (docs/design/humans/barkeeper.md). Everything read is untrusted.

import type { MarkedComment } from '../engine/claim-effects.ts';
import type { OrderActivity } from '../engine/order-changes.ts';
import type { Visibility } from '../engine/sibling-pull-requests.ts';
import { TALK_LABEL } from '../engine/talk.ts';
import { GitHubIssue } from '../schemas/github.ts';
import { checked, expect, issuePath, labelNames } from './answers.ts';
import type { GitHubClient } from './client.ts';
import { githubLogin } from './login.ts';
import { githubIssueMarks } from './marks.ts';
import { githubIssueComments, githubOrderActivity } from './order-activity.ts';
import { createGitHubReads } from './reads.ts';
import { repositoryVisibilities } from './repository-visibility.ts';
import { githubTargetTracker } from './tracker.ts';

export interface TalkTicket {
  title: string;
  body: string;
  labels: string[];
  state: 'open' | 'closed';
  pullRequest: boolean;
  comments: readonly { id: number; by: string | undefined; body: string; updated: string }[];
}

export const githubTalkDesk = (client: GitHubClient) => {
  const reads = createGitHubReads(client);
  // Neither of the two writes it makes reads who gh is.
  const marks = githubIssueMarks({ client, reads, login: '' });
  return {
    /** The ticket with every comment; undefined where GitHub has none of that number. */
    ticket: async (
      repo: string,
      issue: number,
      signal?: AbortSignal,
    ): Promise<TalkTicket | undefined> => {
      const answer = await reads.get(issuePath(repo, issue), signal);
      if (answer.status === 404 || answer.status === 410) return undefined;
      const what = `the issue ${repo}#${issue}`;
      const found = checked(GitHubIssue, expect(answer, 200, what).body, what);
      return {
        title: found.title ?? '',
        body: found.body ?? '',
        labels: labelNames(found.labels),
        state: found.state,
        pullRequest: found.pull_request !== undefined,
        comments: await githubIssueComments(reads)(repo, issue, signal),
      };
    },
    /** The open issues of `repo` that wait for a talk. */
    talks: async (repo: string, signal?: AbortSignal) =>
      (await githubTargetTracker(reads).issues(repo, { labels: [TALK_LABEL] }, signal)).filter(
        ({ pullRequest }) => !pullRequest,
      ),
    /** Who made each change of its title and text, and when. */
    changes: async (
      repo: string,
      issue: number,
    ): Promise<Pick<OrderActivity, 'renamed' | 'edited'>> =>
      githubOrderActivity(reads, client)(repo, issue),
    login: () => githubLogin(client),
    edit: async (
      repo: string,
      issue: number,
      change: { body: string; title?: string },
    ): Promise<void> => {
      const answer = await client.rest('PATCH', issuePath(repo, issue), change);
      expect(answer, 200, `rewriting ${repo}#${issue}`);
    },
    comment: (repo: string, issue: number, body: MarkedComment) => marks.comment(repo, issue, body),
    removeLabel: (repo: string, issue: number, label: string) =>
      marks.removeLabel(repo, issue, label),
    visibility: async (repo: string, signal?: AbortSignal): Promise<Visibility> => {
      const visibilities = repositoryVisibilities(client, [repo]);
      await visibilities.read(signal);
      return visibilities.of(repo);
    },
  };
};

export type TalkDesk = ReturnType<typeof githubTalkDesk>;
