// What a discussion, `foedrum not-now`, `ticket`, `milestone` and the Barkeeper's start text read
// and write of tickets on GitHub, through gh's own login (docs/design/humans/barkeeper.md).
// Everything read is untrusted.

import type { Visibility } from '../engine/sibling-pull-requests.ts';
import { TALK_LABEL } from '../engine/talk.ts';
import { GitHubIssue, GitHubListedIssue, GitHubMilestone } from '../schemas/github.ts';
import { checked, expect, issuePath, labelNames, repoPath } from './answers.ts';
import type { GitHubClient } from './client.ts';
import { githubLogin } from './login.ts';
import { githubIssueMarks } from './marks.ts';
import { githubIssueComments, githubOrderActivity } from './order-activity.ts';
import { createGitHubReads, pageSize } from './reads.ts';
import { repositoryVisibilities } from './repository-visibility.ts';
import { githubTargetTracker } from './tracker.ts';

/** A ticket without its comments. */
export interface TicketIssue {
  title: string;
  body: string;
  labels: string[];
  state: 'open' | 'closed';
  pullRequest: boolean;
  /** The title of its milestone; none where it is in none. */
  milestone?: string | undefined;
}

export interface TalkTicket extends TicketIssue {
  comments: readonly { id: number; by: string | undefined; body: string; updated: string }[];
}

export const githubTalkDesk = (client: GitHubClient) => {
  const reads = createGitHubReads(client);
  // Neither of the two writes it makes reads who gh is.
  const marks = githubIssueMarks({ client, reads, login: '' });
  const ticketIssue = async (repo: string, issue: number): Promise<TicketIssue | undefined> => {
    const answer = await reads.get(issuePath(repo, issue));
    if (answer.status === 404 || answer.status === 410) return undefined;
    const what = `the issue ${repo}#${issue}`;
    const found = checked(GitHubIssue, expect(answer, 200, what).body, what);
    return {
      title: found.title ?? '',
      body: found.body ?? '',
      labels: labelNames(found.labels),
      state: found.state,
      pullRequest: found.pull_request !== undefined,
      milestone: found.milestone?.title,
    };
  };
  const milestonePath = (repo: string): string => `/repos/${repoPath(repo)}/milestones`;
  return {
    issue: ticketIssue,
    /** The ticket with every comment; undefined where GitHub has none of that number. */
    ticket: async (repo: string, issue: number): Promise<TalkTicket | undefined> => {
      const found = await ticketIssue(repo, issue);
      return found && { ...found, comments: await githubIssueComments(reads)(repo, issue) };
    },
    /** Every milestone of `repo`, the closed ones too. */
    milestones: async (repo: string) => {
      const what = `the milestones of ${repo}`;
      const path = `${milestonePath(repo)}?state=all&per_page=${pageSize}`;
      return (await reads.pages(path, what)).map((item) => checked(GitHubMilestone, item, what));
    },
    /** The open issues of the milestone `milestone`, no pull request among them. */
    inMilestone: async (repo: string, milestone: number) => {
      const what = `the open issues of a milestone of ${repo}`;
      const path = `/repos/${repoPath(repo)}/issues?state=open&milestone=${milestone}&sort=created&direction=asc&per_page=${pageSize}`;
      return (await reads.pages(path, what)).flatMap((item) => {
        const issue = checked(GitHubListedIssue, item, what);
        if (issue.pull_request !== undefined) return [];
        const blockedBy = issue.issue_dependencies_summary?.blocked_by ?? 0;
        return [{ number: issue.number, title: issue.title ?? '', blockedBy }];
      });
    },
    blockers: githubTargetTracker(reads).blockers,
    setMilestone: async (repo: string, issue: number, milestone: number): Promise<void> => {
      const answer = await client.rest('PATCH', issuePath(repo, issue), { milestone });
      expect(answer, 200, `setting the milestone of ${repo}#${issue}`);
    },
    closeMilestone: async (repo: string, milestone: number): Promise<void> => {
      const path = `${milestonePath(repo)}/${milestone}`;
      const answer = await client.rest('PATCH', path, { state: 'closed' });
      expect(answer, 200, `closing a milestone of ${repo}`);
    },
    /** The open issues of `repo` that wait for a talk. */
    talks: async (repo: string) =>
      (await githubTargetTracker(reads).issues(repo, { labels: [TALK_LABEL] })).filter(
        ({ pullRequest }) => !pullRequest,
      ),
    /** Who made each change of its title and text, and when. */
    changes: githubOrderActivity(reads, client),
    login: () => githubLogin(client),
    edit: async (
      repo: string,
      issue: number,
      change: { body: string; title?: string },
    ): Promise<void> => {
      const answer = await client.rest('PATCH', issuePath(repo, issue), change);
      expect(answer, 200, `rewriting ${repo}#${issue}`);
    },
    comment: marks.comment,
    removeLabel: marks.removeLabel,
    visibility: async (repo: string): Promise<Visibility> => {
      const visibilities = repositoryVisibilities(client, [repo]);
      await visibilities.read();
      return visibilities.of(repo);
    },
  };
};

export type TalkDesk = ReturnType<typeof githubTalkDesk>;
