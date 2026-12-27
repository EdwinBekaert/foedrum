// What a review reads of a pull request on GitHub: its title and body, its comments and its merge
// brief. All of it is text other people may have written.

import type { ReviewPromptInput } from '../brewers/review-session.ts';
import { pullRequestOf } from '../schemas/events.ts';
import { GitHubComment, GitHubReviewedPullRequest } from '../schemas/github.ts';
import { checked, refused, repoPath } from './answers.ts';
import { type GitHubReads, pageSize } from './reads.ts';

/** The newest comments a review reads. */
const MOST_COMMENTS = 50;

/** The most of one text a review reads: the longest GitHub takes. */
const MOST_TEXT = 65_536;

/**
 * The texts of the pull request at `url`, with `issue`, the order's, and `brief`, the id of its
 * latest merge brief when it has one.
 */
export const githubReviewInputs =
  (reads: GitHubReads) =>
  async (
    url: string,
    issue: string,
    brief: number | undefined,
    signal?: AbortSignal,
  ): Promise<ReviewPromptInput> => {
    const { repo, number } = pullRequestOf(url);
    const what = `the pull request ${repo}#${number}`;
    const answer = await reads.get(`/repos/${repoPath(repo)}/pulls/${number}`, signal);
    if (answer.status !== 200) throw refused(answer.status, answer.body, what);
    const pull = checked(GitHubReviewedPullRequest, answer.body, what);
    const listed = `/repos/${repoPath(repo)}/issues/${number}/comments?per_page=${pageSize}`;
    const comments = (await reads.pages(listed, `the comments of ${what}`, signal)).map((item) =>
      checked(GitHubComment, item, `the comments of ${what}`),
    );
    const said = ({ user, body = '' }: (typeof comments)[number]): string =>
      `${user?.login ?? 'a deleted account'}: ${body}`.slice(0, MOST_TEXT);
    const briefed = comments.find(({ id }) => id === brief);
    return {
      issue: issue.slice(0, MOST_TEXT),
      pullRequest: [pull.title, pull.body].filter(Boolean).join('\n\n').slice(0, MOST_TEXT),
      comments: comments
        .filter((each) => each !== briefed)
        .slice(-MOST_COMMENTS)
        .map(said),
      brief: briefed === undefined ? 'No merge brief is posted on this head.' : said(briefed),
    };
  };
