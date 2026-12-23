// The marks of a claimed issue on GitHub (docs/design/intake/target-issues.md): its assignee, its
// label and the Brewery's comments, as the Brewery's own identity (`login`, gh's) sees and makes
// them. Reads are conditional; a comment counts only when `login` made it.

import type { IssueMarks } from '../engine/claim-effects.ts';
import type { FollowOnHost } from '../engine/follow-on-issues.ts';
import { claimRef, same } from '../engine/issue-claims.ts';
import type { LaneLabelHost } from '../engine/lane-labels.ts';
import type { MutantsIssueHost } from '../engine/mutants-cap.ts';
import {
  GitHubComment,
  GitHubError,
  GitHubIssue,
  GitHubValidationError,
} from '../schemas/github.ts';
import { assigneeLogins, checked, labelNames, refused, repoPath, saysDeleted } from './answers.ts';
import { LABEL_COLOR } from './brewery-repository.ts';
import type { GitHubAnswer, GitHubClient } from './client.ts';
import { openedIssuesQuery } from './opened-issues.ts';
import { type GitHubReads, pageSize } from './reads.ts';

export interface GitHubIssueMarksOptions {
  client: GitHubClient;
  reads: GitHubReads;
  /** The GitHub login gh uses. */
  login: string;
}

// The API path of the issue, checked before it becomes part of a URL.
const issuePath = (repo: string, issue: number): string => {
  claimRef(issue);
  return `/repos/${repoPath(repo)}/issues/${issue}`;
};

// The answer when its status is `status`, else the refusal naming `what`.
const expect = (answer: GitHubAnswer, status: number, what: string): GitHubAnswer => {
  if (answer.status !== status) throw refused(answer.status, answer.body, what);
  return answer;
};

const alreadyExists = ({ code }: { code: string }): boolean => code === 'already_exists';

export const githubIssueMarks = (
  options: GitHubIssueMarksOptions,
): IssueMarks &
  Pick<LaneLabelHost, 'createLabel'> &
  Pick<FollowOnHost, 'milestone'> &
  MutantsIssueHost => {
  const { client, reads, login } = options;
  // The issues `query` lists in `repo` that carry `marker` and that its own login opened.
  const marked = async (repo: string, query: string, marker: string, signal?: AbortSignal) => {
    const what = `the issues ${login} opened in ${repo}`;
    const path = `/repos/${repoPath(repo)}/issues?${query}`;
    return (await reads.pages(path, what, signal)).flatMap((item) => {
      const issue = checked(GitHubIssue, item, what);
      const author = issue.user?.login;
      if (issue.pull_request !== undefined || author === undefined || !same(author, login))
        return [];
      return issue.body?.includes(marker) === true ? [{ ...issue, body: issue.body }] : [];
    });
  };
  // The issue in GitHub's answer for it.
  const issueIn = (answer: GitHubAnswer, repo: string, issue: number) => {
    const what = `the issue ${repo}#${issue}`;
    return checked(GitHubIssue, expect(answer, 200, what).body, what);
  };
  const read = async (repo: string, issue: number, signal?: AbortSignal) =>
    issueIn(await reads.get(issuePath(repo, issue), signal), repo, issue);
  // As `read`, but undefined for an issue a person deleted. GitHub answers 410 for that, and also
  // for every issue of a repository that turned issues off; a 404 may be a token that lost access.
  const readUnlessDeleted = async (repo: string, issue: number, signal?: AbortSignal) => {
    const answer = await reads.get(issuePath(repo, issue), signal);
    return saysDeleted(answer.status, answer.body) ? undefined : issueIn(answer, repo, issue);
  };
  return {
    assignees: async (repo, issue, signal) =>
      assigneeLogins((await read(repo, issue, signal)).assignees),
    assign: async (repo, issue, assignee, signal) => {
      const what = `assigning ${assignee} to ${repo}#${issue}`;
      const path = `${issuePath(repo, issue)}/assignees`;
      const answer = expect(
        await client.rest('POST', path, { assignees: [assignee] }, signal),
        201,
        what,
      );
      // GitHub drops an assignee without access to the repository, and answers 201 all the same.
      const { assignees } = checked(GitHubIssue, answer.body, what);
      if (!(assignees ?? []).some((account) => same(account.login, assignee))) {
        throw new Error(
          `GitHub did not assign ${assignee} to ${repo}#${issue}: the user may lack access to it`,
        );
      }
    },
    labels: async (repo, issue, signal) => labelNames((await read(repo, issue, signal)).labels),
    addLabel: async (repo, issue, label, signal) => {
      const path = `${issuePath(repo, issue)}/labels`;
      const answer = await client.rest('POST', path, { labels: [label] }, signal);
      expect(answer, 200, `labelling ${repo}#${issue} ${label}`);
    },
    createLabel: async (repo, label, signal) => {
      const path = `/repos/${repoPath(repo)}/labels`;
      const answer = await client.rest('POST', path, { name: label, color: LABEL_COLOR }, signal);
      // There already: made by a run before, or by hand.
      const error = GitHubValidationError.safeParse(answer.body);
      if (answer.status === 422 && error.success && error.data.errors.some(alreadyExists)) return;
      expect(answer, 201, `making the label ${label} in ${repo}`);
    },
    removeLabel: async (repo, issue, label, signal) => {
      const path = `${issuePath(repo, issue)}/labels/${encodeURIComponent(label)}`;
      const answer = await client.rest('DELETE', path, undefined, signal);
      // Not on the issue: removed already.
      const error = GitHubError.safeParse(answer.body);
      if (answer.status === 404 && error.success && error.data.message === 'Label does not exist')
        return;
      expect(answer, 200, `removing the label ${label} from ${repo}#${issue}`);
    },
    findComment: async (repo, issue, marker, signal) => {
      const what = `the comments of ${repo}#${issue}`;
      const path = `${issuePath(repo, issue)}/comments?per_page=${pageSize}`;
      for (const item of await reads.pages(path, what, signal)) {
        const comment = checked(GitHubComment, item, what);
        // Keys are predictable: a comment by anyone else never counts.
        const author = comment.user?.login;
        if (author !== undefined && same(author, login) && comment.body?.includes(marker) === true)
          return comment.id;
      }
      return undefined;
    },
    comment: async (repo, issue, body, signal) => {
      const what = `commenting on ${repo}#${issue}`;
      const path = `${issuePath(repo, issue)}/comments`;
      const answer = expect(await client.rest('POST', path, { body }, signal), 201, what);
      return checked(GitHubComment, answer.body, what).id;
    },
    title: async (repo, issue, signal) => {
      const { title } = await read(repo, issue, signal);
      if (title === undefined) throw new Error(`GitHub answered ${repo}#${issue} without a title`);
      return title;
    },
    issueState: async (repo, issue, signal) =>
      (await readUnlessDeleted(repo, issue, signal))?.state ?? 'gone',
    setIssueState: async (repo, issue, state, signal) => {
      const what = `setting ${repo}#${issue} ${state}`;
      expect(await client.rest('PATCH', issuePath(repo, issue), { state }, signal), 200, what);
    },
    // The issues its own login opened, closed ones too: a Brewery issue is found once a merge
    // closed it.
    findIssue: async (repo, marker, signal, orderedAt) =>
      (await marked(repo, openedIssuesQuery(login, orderedAt), marker, signal))[0]?.number,
    openIssuesWith: async (repo, marker, signal) => {
      const query = `state=open&creator=${encodeURIComponent(login)}&per_page=${pageSize}`;
      return (await marked(repo, query, marker, signal)).map(({ number, labels, body }) => ({
        number,
        labels: labelNames(labels),
        body,
      }));
    },
    issueBody: async (repo, issue, signal) => (await read(repo, issue, signal)).body ?? '',
    setIssueBody: async (repo, issue, body, signal) => {
      const what = `adding to ${repo}#${issue}`;
      expect(await client.rest('PATCH', issuePath(repo, issue), { body }, signal), 200, what);
    },
    milestone: async (repo, issue, signal) =>
      (await readUnlessDeleted(repo, issue, signal))?.milestone?.number,
    openIssue: async (repo, title, body, labels, signal, milestone) => {
      const what = `opening an issue in ${repo}`;
      const path = `/repos/${repoPath(repo)}/issues`;
      const request = {
        title,
        body,
        ...(labels.length === 0 ? {} : { labels }),
        ...(milestone === undefined ? {} : { milestone }),
      };
      const answer = await client.rest('POST', path, request, signal);
      return checked(GitHubIssue, expect(answer, 201, what).body, what).number;
    },
  };
};
