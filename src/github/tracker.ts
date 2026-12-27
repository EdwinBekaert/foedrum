// The intake's reads of GitHub (docs/design/intake/polling.md): the open issues of a target
// repository, how a pull request of a batch stands, who added an issue's labels and which issues an
// issue is blocked by, all through conditional reads, so a poll that finds nothing new costs no
// rate limit. Everything it reads is untrusted input, checked field by field.

import type { TargetTracker } from '../engine/intake.ts';
import type { PullRequestState, TargetIssue } from '../engine/issue-claims.ts';
import { notReadyOf } from '../engine/plan-issues.ts';
import { pullRequestOf, Repo } from '../schemas/events.ts';
import {
  GitHubBlocker,
  GitHubIssueEvent,
  GitHubListedIssue,
  GitHubPullRequest,
} from '../schemas/github.ts';
import { assigneeLogins, checked, issuePath, labelNames, refused, repoPath } from './answers.ts';
import { type GitHubReads, pageSize } from './reads.ts';
import { SUB_ISSUES_API_VERSION } from './sub-issues.ts';

/** What the intake reads of an issue GitHub listed. */
const targetIssue = (body: unknown, what: string): TargetIssue => {
  const issue = checked(GitHubListedIssue, body, what);
  const notReady = notReadyOf(issue.body ?? '');
  return {
    number: issue.number,
    ...(issue.title === undefined ? {} : { title: issue.title }),
    ...(notReady === undefined ? {} : { notReady }),
    state: issue.state,
    pullRequest: issue.pull_request !== undefined,
    labels: labelNames(issue.labels),
    milestone: issue.milestone?.title,
    assignees: assigneeLogins(issue.assignees),
    // A deleted account is nobody, so it never opened a Brewery order.
    author: issue.user?.login ?? '',
    created: new Date(issue.created_at).toISOString(),
    // A pull request carries no summary, and the intake never claims one.
    blockedBy: issue.issue_dependencies_summary?.blocked_by ?? 0,
  };
};

export const githubTargetTracker = (reads: GitHubReads): TargetTracker => ({
  issues: async (repo, filter, signal) => {
    const what = `the open issues of ${repo}`;
    const query = new URLSearchParams({
      state: 'open',
      sort: 'created',
      direction: 'asc',
      per_page: String(pageSize),
    });
    // GitHub's `labels` is a list split at commas, so a label with one cannot be named. The
    // milestone stays local: GitHub takes its number, not the title the filter names.
    const labels = filter?.labels ?? [];
    if (labels.length > 0 && labels.every((label) => !label.includes(','))) {
      query.set('labels', labels.join(','));
    }
    const path = `/repos/${repoPath(repo)}/issues?${query}`;
    const items = await reads.pages(path, what, signal);
    return items.map((item) => targetIssue(item, what));
  },
  pullRequest: async (url, signal): Promise<PullRequestState> => {
    const { repo, number } = pullRequestOf(url);
    const what = `the pull request ${repo}#${number}`;
    const answer = await reads.get(`/repos/${repoPath(repo)}/pulls/${number}`, signal);
    if (answer.status !== 200) throw refused(answer.status, answer.body, what);
    const pull = checked(GitHubPullRequest, answer.body, what);
    if (pull.merged === true || (pull.merged_at ?? null) !== null) return 'merged';
    return pull.state;
  },
  labelsAdded: async (repo, issue, signal) => {
    const what = `the events of ${repo}#${issue}`;
    // An event has no body anyone writes, so a page of 100 stays far under the answer limit, and
    // most issues take one conditional read.
    const path = `${issuePath(repo, issue)}/events?per_page=100`;
    const events = (await reads.pages(path, what, signal)).map((item) =>
      checked(GitHubIssueEvent, item, what),
    );
    // Sorted by id, which GitHub gives in the order the events happened, whatever the pages say.
    return events
      .sort((one, other) => one.id - other.id)
      .flatMap(({ event, actor, label }) => {
        if (event !== 'labeled') return [];
        if (label === undefined) throw new Error(`${what} has a labeled event without its label`);
        return [{ label: label.name, by: actor?.login }];
      });
  },
  blockers: async (repo, issue, signal) => {
    const what = `the blockers of ${repo}#${issue}`;
    // Each link is an issue as long as any: pages of the listing's size stay under the answer limit.
    const path = `${issuePath(repo, issue)}/dependencies/blocked_by?per_page=${pageSize}`;
    // A dependency call, so under the version these were tried under, as the Brewery's.
    const version = { 'x-github-api-version': SUB_ISSUES_API_VERSION };
    return (await reads.pages(path, what, signal, undefined, version)).map((item) => {
      const { number, state, repository_url } = checked(GitHubBlocker, item, what);
      // A blocker may be in another repository, which only its `repository_url` names.
      const named = Repo.safeParse(/\/repos\/([^/]+\/[^/]+)$/.exec(repository_url)?.[1]);
      if (!named.success) throw new Error(`GitHub's answer to ${what} is not what it should be`);
      return { repo: named.data, number, state };
    });
  },
});
