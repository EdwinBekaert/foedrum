// What a review reads of a pull request on GitHub: its title and body, its comments and its merge
// brief. All of it is text other people may have written.

import type { ReviewPromptInput } from '../brewers/review-session.ts';
import { pullRequestOf } from '../schemas/events.ts';
import { GitHubComment, GitHubReviewedPullRequest } from '../schemas/github.ts';
import { checked, issuePath, refused, repoPath } from './answers.ts';
import { type GitHubReads, pageSize } from './reads.ts';

/** The newest comments a review reads. */
const MOST_COMMENTS = 50;

/** The most of one text a review reads: the longest GitHub takes. */
const MOST_TEXT = 65_536;

/** The most the comments take together, so that a few long ones cannot fill a whole prompt. */
const MOST_COMMENT_TEXT = 200_000;

/** The newest of `texts` that fit together in `room` characters, oldest first. */
const newestWithin = (texts: readonly string[], room: number): string[] => {
  let left = room;
  const kept: string[] = [];
  for (const text of texts.toReversed()) {
    if (text.length > left) break;
    left -= text.length;
    kept.unshift(text);
  }
  return kept;
};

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
    const listed = `${issuePath(repo, number)}/comments?per_page=${pageSize}`;
    const comments = (await reads.pages(listed, `the comments of ${what}`, signal)).map((item) =>
      checked(GitHubComment, item, `the comments of ${what}`),
    );
    const said = ({ user, body = '' }: (typeof comments)[number]): string =>
      `${user?.login ?? 'a deleted account'}: ${body}`.slice(0, MOST_TEXT);
    const briefed = comments.find(({ id }) => id === brief);
    const newest = comments
      .filter((each) => each !== briefed)
      .slice(-MOST_COMMENTS)
      .map(said);
    const kept = newestWithin(newest, MOST_COMMENT_TEXT);
    const cut = newest.length - kept.length;
    return {
      issue: issue.slice(0, MOST_TEXT),
      pullRequest: [pull.title, pull.body].filter(Boolean).join('\n\n').slice(0, MOST_TEXT),
      comments:
        cut === 0 ? kept : [`Foedrum: oldest comments left out for room, ${cut} of them`, ...kept],
      brief: briefed === undefined ? 'No merge brief is posted on this head.' : said(briefed),
    };
  };
