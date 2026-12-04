// What Foedrum reads of GitHub's answers (ADR 0033): a regression test of what each schema of
// src/schemas/github.ts accepts and refuses, parsed from synthetic answers. Each schema has the
// answers GitHub gives and, beside them, near misses: the answer with one field gone, one of the
// wrong kind, or one past a limit. GitHub adds fields freely, so an unknown field is never one.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CommentMinimized,
  ConvertedToDraft,
  GitCommit,
  GitHubActivityComment,
  GitHubBlocker,
  GitHubCheckRun,
  GitHubComment,
  GitHubCommitStatus,
  GitHubCompare,
  GitHubError,
  GitHubFileContents,
  GitHubGitCommit,
  GitHubIssue,
  GitHubIssueEdits,
  GitHubIssueEvent,
  GitHubIssueWithId,
  GitHubLatestRelease,
  GitHubLatestTag,
  GitHubListedIssue,
  GitHubOpenedPullRequest,
  GitHubOrderComment,
  GitHubPage,
  GitHubPullRequest,
  GitHubPullRequestHead,
  GitHubRepository,
  GitHubRepositoryVisibility,
  GitHubReview,
  GitHubReviewComment,
  GitHubUser,
  GitHubValidationError,
  GitHubValidationErrors,
  GitHubWrappedPage,
  GitRef,
  MarkedReady,
  MinimizedComment,
  RepositoryId,
} from '../../src/schemas/github.ts';

type Schema = {
  parse: (value: unknown) => unknown;
  safeParse: (value: unknown) => { success: boolean };
};
/** An answer a schema accepts, and what it parses to when that differs from the answer. */
type Accepted = [name: string, answer: unknown, parsed?: unknown];
type Refused = [name: string, answer: unknown];

const describeSchema = (
  name: string,
  schema: Schema,
  accepted: Accepted[],
  refused: Refused[],
): void => {
  describe(name, () => {
    for (const [what, answer, parsed] of accepted) {
      it(`accepts ${what}`, () => {
        assert.deepEqual(schema.parse(answer), parsed === undefined ? answer : parsed);
      });
    }
    for (const [what, answer] of refused) {
      it(`refuses ${what}`, () => {
        assert.equal(schema.safeParse(answer).success, false);
      });
    }
  });
};

/** `object` without `key`. */
const without = (object: Record<string, unknown>, key: string): Record<string, unknown> => {
  const { [key]: _gone, ...rest } = object;
  return rest;
};

const sha = 'a'.repeat(40);
const sha256 = 'a'.repeat(64);
const time = '2026-10-23T09:00:00Z';
const timeWithOffset = '2026-10-23T11:00:00+02:00';

describeSchema(
  'GitCommit',
  GitCommit,
  [
    ['a sha alone', { sha }],
    ['a sha with a message', { sha, message: 'claim' }],
  ],
  [
    ['a SHA-256 commit id', { sha: sha256 }],
    ['a sha of 39 characters', { sha: 'a'.repeat(39) }],
    ['a sha in capitals', { sha: 'A'.repeat(40) }],
    ['a sha that is not hex', { sha: 'g'.repeat(40) }],
    ['a missing sha', { message: 'claim' }],
    ['a message that is no string', { sha, message: 7 }],
  ],
);

describeSchema(
  'GitRef',
  GitRef,
  [['a ref at a commit', { ref: 'refs/heads/main', object: { type: 'commit', sha } }]],
  [
    [
      'a ref at a SHA-256 commit id',
      { ref: 'refs/heads/main', object: { type: 'commit', sha: sha256 } },
    ],
    ['a missing object', { ref: 'refs/heads/main' }],
    ['an object without a type', { ref: 'refs/heads/main', object: { sha } }],
    ['an object without a sha', { ref: 'refs/heads/main', object: { type: 'commit' } }],
    ['a missing ref', { object: { type: 'commit', sha } }],
    // A partial ref name gives a list, never one ref.
    [
      'the list a partial name gives',
      [{ ref: 'refs/heads/main', object: { type: 'commit', sha } }],
    ],
  ],
);

describeSchema(
  'GitHubPage',
  GitHubPage,
  [
    ['an empty page', []],
    ['a page of items of any kind', [1, 'a', null, { x: 1 }]],
  ],
  [
    ['an object', { items: [] }],
    ['null', null],
  ],
);

describeSchema(
  'GitHubWrappedPage',
  GitHubWrappedPage,
  [
    ['an object of a list', { total_count: 0, check_runs: [] }],
    ['an empty object', {}],
  ],
  [
    ['a list', []],
    ['null', null],
  ],
);

describeSchema(
  'GitHubError',
  GitHubError,
  [
    [
      'a message, without the fields GitHub adds',
      { message: 'Not Found', status: '404' },
      { message: 'Not Found' },
    ],
  ],
  [
    ['a missing message', { status: '404' }],
    ['a message that is no string', { message: 404 }],
  ],
);

describeSchema(
  'GitHubValidationError',
  GitHubValidationError,
  [
    ['errors with codes', { errors: [{ code: 'already_exists' }, { code: 'invalid' }] }],
    ['no errors', { errors: [] }],
  ],
  [
    ['a missing errors', { message: 'Validation Failed' }],
    ['errors that are no list', { errors: { code: 'invalid' } }],
    ['an error without a code', { errors: [{ message: 'invalid' }] }],
    ['an error with a code that is no string', { errors: [{ code: 1 }] }],
  ],
);

describeSchema(
  'RepositoryId',
  RepositoryId,
  [['a repository id', { repository: { id: 'R_kgDOA' } }]],
  [
    ['an empty id', { repository: { id: '' } }],
    ['an id that is a number', { repository: { id: 7 } }],
    ['a missing id', { repository: {} }],
    ['a repository that is null, as GraphQL gives for one it cannot find', { repository: null }],
    ['a missing repository', {}],
  ],
);

const issue = {
  number: 12,
  state: 'open',
  user: { login: 'alice' },
  labels: ['bug', { name: 'foedrum:ordered' }],
};

describeSchema(
  'GitHubIssue',
  GitHubIssue,
  [
    ['an issue of its required fields', issue],
    [
      'an issue with every field',
      {
        ...issue,
        state: 'closed',
        milestone: { title: 'M1' },
        assignees: [{ login: 'bob' }],
        pull_request: { url: 'https://example.test/pull/12' },
        title: 'An order',
        body: 'The text',
      },
    ],
    ['an issue of a deleted account', { ...issue, user: null }],
    [
      'an issue with no milestone, assignees or text',
      { ...issue, milestone: null, assignees: null, body: null },
    ],
    ['an issue without labels', { ...issue, labels: [] }],
    [
      'an issue, without the fields GitHub adds',
      { ...issue, node_id: 'I_1', locked: false },
      issue,
    ],
  ],
  [
    ['number 0', { ...issue, number: 0 }],
    ['a fractional number', { ...issue, number: 1.5 }],
    ['a missing number', without(issue, 'number')],
    ['a state that is neither open nor closed', { ...issue, state: 'merged' }],
    ['a missing state', without(issue, 'state')],
    ['a missing user', without(issue, 'user')],
    ['a user without a login', { ...issue, user: {} }],
    ['a missing labels', without(issue, 'labels')],
    ['a label object without a name', { ...issue, labels: [{ id: 1 }] }],
    ['a label that is a number', { ...issue, labels: [7] }],
    ['a milestone without a title', { ...issue, milestone: {} }],
    ['an assignee without a login', { ...issue, assignees: [{}] }],
    ['a title that is a number', { ...issue, title: 7 }],
    ['a body that is a number', { ...issue, body: 7 }],
  ],
);

describeSchema(
  'GitHubIssueWithId',
  GitHubIssueWithId,
  [['an issue with its REST id', { ...issue, id: 9001 }]],
  [
    ['an issue without its id', issue],
    ['an id of 0', { ...issue, id: 0 }],
    ['an id that is a string', { ...issue, id: '9001' }],
    ['an id without the issue fields', { id: 9001 }],
  ],
);

const listed = {
  ...issue,
  created_at: time,
  issue_dependencies_summary: { blocked_by: 0 },
};

describeSchema(
  'GitHubListedIssue',
  GitHubListedIssue,
  [
    ['an issue with its summary', listed],
    [
      'an issue blocked by two open issues',
      { ...listed, issue_dependencies_summary: { blocked_by: 2 } },
    ],
    ['a creation time with an offset', { ...listed, created_at: timeWithOffset }],
    [
      'a pull request, which carries no summary',
      { ...without(listed, 'issue_dependencies_summary'), pull_request: {} },
    ],
  ],
  [
    ['an issue without a summary', without(listed, 'issue_dependencies_summary')],
    ['a missing creation time', without(listed, 'created_at')],
    ['a creation time of a date only', { ...listed, created_at: '2026-10-23' }],
    ['a creation time that is no date', { ...listed, created_at: 'yesterday' }],
    [
      'a summary of negative blocked_by',
      { ...listed, issue_dependencies_summary: { blocked_by: -1 } },
    ],
    [
      'a summary of fractional blocked_by',
      { ...listed, issue_dependencies_summary: { blocked_by: 0.5 } },
    ],
    ['a summary without blocked_by', { ...listed, issue_dependencies_summary: {} }],
    ['an issue of a number 0', { ...listed, number: 0 }],
  ],
);

const blocker = { number: 3, state: 'open', repository_url: 'https://api.github.com/repos/a/b' };

describeSchema(
  'GitHubBlocker',
  GitHubBlocker,
  [
    ['a number, a state and a repository', blocker],
    ['a closed blocker', { ...blocker, state: 'closed' }],
    ['a blocker, without the other fields of an issue', { ...issue, ...blocker }, blocker],
  ],
  [
    ['a missing repository_url', without(blocker, 'repository_url')],
    ['a repository_url that is no string', { ...blocker, repository_url: 7 }],
    ['a state that is neither open nor closed', { ...blocker, state: 'merged' }],
    ['a missing state', without(blocker, 'state')],
    ['number 0', { ...blocker, number: 0 }],
    ['a missing number', without(blocker, 'number')],
  ],
);

const event = { id: 5, event: 'labeled' };

describeSchema(
  'GitHubIssueEvent',
  GitHubIssueEvent,
  [
    ['an event of an id and a kind', event],
    [
      'a labeled event with its label, actor and time',
      {
        ...event,
        label: { name: 'foedrum:ordered' },
        actor: { login: 'alice' },
        created_at: timeWithOffset,
      },
    ],
    ['an event of a deleted account', { ...event, actor: null }],
  ],
  [
    ['id 0', { ...event, id: 0 }],
    ['a missing id', without(event, 'id')],
    ['a missing event', without(event, 'event')],
    ['a label without a name', { ...event, label: {} }],
    ['a label that is null', { ...event, label: null }],
    ['an actor without a login', { ...event, actor: {} }],
    ['a time of a date only', { ...event, created_at: '2026-10-23' }],
    ['a time that is null', { ...event, created_at: null }],
  ],
);

const edits = {
  repository: {
    issue: {
      lastEditedAt: timeWithOffset,
      userContentEdits: {
        pageInfo: { hasNextPage: false },
        nodes: [
          { editedAt: time, editor: { login: 'alice' } },
          { editedAt: time, editor: null },
        ],
      },
    },
  },
};
const editsWith = (issueFields: Record<string, unknown>): unknown => ({
  repository: { issue: { ...edits.repository.issue, ...issueFields } },
});
const editsOf = (userContentEdits: Record<string, unknown>): unknown =>
  editsWith({
    userContentEdits: { ...edits.repository.issue.userContentEdits, ...userContentEdits },
  });

describeSchema(
  'GitHubIssueEdits',
  GitHubIssueEdits,
  [
    ['the edits of an issue, an editor deleted since too', edits],
    [
      'an issue never edited',
      editsWith({
        lastEditedAt: null,
        userContentEdits: { pageInfo: { hasNextPage: false }, nodes: [] },
      }),
    ],
    ['edits with a page after them', editsOf({ pageInfo: { hasNextPage: true } })],
  ],
  [
    ['a missing lastEditedAt', editsWith({ lastEditedAt: undefined })],
    ['a lastEditedAt of a date only', editsWith({ lastEditedAt: '2026-10-23' })],
    ['a missing hasNextPage', editsOf({ pageInfo: {} })],
    ['a hasNextPage that is a string', editsOf({ pageInfo: { hasNextPage: 'false' } })],
    ['nodes that are no list', editsOf({ nodes: {} })],
    ['an edit without editedAt', editsOf({ nodes: [{ editor: null }] })],
    ['an edit of a date only', editsOf({ nodes: [{ editedAt: '2026-10-23', editor: null }] })],
    ['an edit without an editor key', editsOf({ nodes: [{ editedAt: time }] })],
    ['an editor without a login', editsOf({ nodes: [{ editedAt: time, editor: {} }] })],
    [
      'an issue that is null, as GraphQL gives for one it cannot find',
      { repository: { issue: null } },
    ],
  ],
);

describeSchema(
  'GitHubPullRequest',
  GitHubPullRequest,
  [
    ['an open pull request of its state alone', { state: 'open' }],
    [
      'a merged pull request with every field',
      {
        state: 'closed',
        merged: true,
        merged_at: time,
        merge_commit_sha: sha,
        body: 'Closes #1',
        draft: false,
        node_id: 'PR_kwDO1',
      },
    ],
    [
      'a pull request not merged',
      { state: 'closed', merged: false, merged_at: null, merge_commit_sha: null },
    ],
    ['a pull request without a description', { state: 'open', body: null }],
  ],
  [
    ['a state that is neither open nor closed', { state: 'merged' }],
    ['a missing state', { merged: true }],
    ['a merged that is a string', { state: 'closed', merged: 'true' }],
    ['a merge commit of a SHA-256 id', { state: 'closed', merge_commit_sha: sha256 }],
    ['a merge commit in capitals', { state: 'closed', merge_commit_sha: 'A'.repeat(40) }],
    ['a draft that is a string', { state: 'open', draft: 'yes' }],
    ['an empty node id', { state: 'open', node_id: '' }],
    ['a body that is a number', { state: 'open', body: 7 }],
  ],
);

const release = { tag_name: 'v1.2.0', published_at: time };

describeSchema(
  'GitHubLatestRelease',
  GitHubLatestRelease,
  [
    ['a tag and a publish time', release],
    [
      'a release with its page and notes',
      {
        ...release,
        html_url: 'https://example.test/releases/v1.2.0',
        body: 'Notes',
        published_at: timeWithOffset,
      },
    ],
    ['a release without notes', { ...release, body: null }],
  ],
  [
    ['a missing tag_name', without(release, 'tag_name')],
    ['a missing published_at', without(release, 'published_at')],
    ['a published_at of a date only', { ...release, published_at: '2026-10-23' }],
    ['a published_at that is null, as a draft release has', { ...release, published_at: null }],
    ['a html_url that is null', { ...release, html_url: null }],
    ['a body that is a number', { ...release, body: 7 }],
  ],
);

const tagged = (target: unknown, name = 'v1') => ({
  repository: { refs: { nodes: [{ name, target }] } },
});
const commitDate = { committedDate: time };

describeSchema(
  'GitHubLatestTag',
  GitHubLatestTag,
  [
    ['no tag', { repository: { refs: { nodes: [] } } }],
    ['a lightweight tag, whose target is its commit', tagged(commitDate)],
    ['an annotated tag, whose target is a tag of a commit', tagged({ target: commitDate })],
    ['a commit date with an offset', tagged({ committedDate: timeWithOffset })],
    // A tag of a tree or a blob has no commit date; it is read, and is left without a target.
    [
      'a tag of a tree, without a target',
      tagged({ oid: 'x' }),
      { repository: { refs: { nodes: [{ name: 'v1', target: undefined }] } } },
    ],
  ],
  [
    [
      'two tags',
      {
        repository: {
          refs: {
            nodes: [
              { name: 'v1', target: commitDate },
              { name: 'v2', target: commitDate },
            ],
          },
        },
      },
    ],
    ['a tag without a name', { repository: { refs: { nodes: [{ target: commitDate }] } } }],
    ['a tag without a target', { repository: { refs: { nodes: [{ name: 'v1' }] } } }],
    ['a tag whose target is null', tagged(null)],
    ['a tag whose target is a string', tagged('v1')],
    ['nodes that are no list', { repository: { refs: { nodes: {} } } }],
    ['a missing refs', { repository: {} }],
    ['a repository that is null, as GraphQL gives for one it cannot find', { repository: null }],
  ],
);

describeSchema(
  'GitHubGitCommit',
  GitHubGitCommit,
  [
    ['a commit date', { committer: { date: time } }],
    ['a commit date with an offset', { committer: { date: timeWithOffset } }],
  ],
  [
    ['a missing committer', {}],
    ['a committer without a date', { committer: {} }],
    ['a date of a date only', { committer: { date: '2026-10-23' } }],
    ['a date that is a number', { committer: { date: 1761210000 } }],
  ],
);

describeSchema(
  'GitHubCompare',
  GitHubCompare,
  ['ahead', 'behind', 'identical', 'diverged'].map(
    (status): Accepted => [`the status ${status}`, { status }],
  ),
  [
    ['a status of none of the four', { status: 'merged' }],
    ['a status in capitals', { status: 'Ahead' }],
    ['a missing status', { ahead_by: 1 }],
  ],
);

describeSchema(
  'GitHubPullRequestHead',
  GitHubPullRequestHead,
  [['a head commit', { head: { sha } }, { head: { sha } }]],
  [
    ['a head of a SHA-256 commit id', { head: { sha: sha256 } }],
    ['a head without a sha', { head: {} }],
    ['a missing head', {}],
  ],
);

const checkRun = { name: 'build', status: 'completed' };

describeSchema(
  'GitHubCheckRun',
  GitHubCheckRun,
  [
    ['a check run of a name and a status', checkRun],
    [
      'a finished check run of GitHub Actions',
      {
        ...checkRun,
        id: 99,
        app: { slug: 'github-actions' },
        conclusion: 'failure',
        html_url: 'https://example.test/runs/99',
      },
    ],
    [
      'a check run still running',
      { ...checkRun, status: 'in_progress', conclusion: null, html_url: null },
    ],
    ['a check run of no app', { ...checkRun, app: null }],
    ['a check run of an app without a slug', { ...checkRun, app: { slug: null } }],
    ['a check run of an app of no slug key', { ...checkRun, app: {} }],
  ],
  [
    ['a missing name', without(checkRun, 'name')],
    ['a missing status', without(checkRun, 'status')],
    ['an id that is a string', { ...checkRun, id: '99' }],
    ['a slug that is a number', { ...checkRun, app: { slug: 7 } }],
    ['a conclusion that is a number', { ...checkRun, conclusion: 1 }],
    ['an html_url that is a number', { ...checkRun, html_url: 1 }],
  ],
);

const review = { id: 4, user: { login: 'alice' }, state: 'CHANGES_REQUESTED' };

describeSchema(
  'GitHubReview',
  GitHubReview,
  [
    ['a review of an id, a user and a state', review],
    ['a review with its text and commit', { ...review, body: 'Fix this', commit_id: sha }],
    ['a review of a deleted account', { ...review, user: null }],
    ['a review without text or commit', { ...review, body: null, commit_id: null }],
  ],
  [
    ['id 0', { ...review, id: 0 }],
    ['a fractional id', { ...review, id: 1.5 }],
    ['a missing id', without(review, 'id')],
    ['a missing user', without(review, 'user')],
    ['a user without a login', { ...review, user: {} }],
    ['a missing state', without(review, 'state')],
    ['a body that is a number', { ...review, body: 7 }],
    ['a commit_id that is a number', { ...review, commit_id: 7 }],
  ],
);

const reviewComment = { path: 'src/a.ts', body: 'Rename this' };

describeSchema(
  'GitHubReviewComment',
  GitHubReviewComment,
  [
    ['a comment of a path and a body', reviewComment],
    ['a comment on a line', { ...reviewComment, line: 12 }],
    ['an outdated comment, with no line', { ...reviewComment, line: null }],
  ],
  [
    ['a missing path', without(reviewComment, 'path')],
    ['a missing body', without(reviewComment, 'body')],
    ['a fractional line', { ...reviewComment, line: 1.5 }],
    ['a line that is a string', { ...reviewComment, line: '12' }],
  ],
);

const status = { context: 'ci/build', state: 'success' };

describeSchema(
  'GitHubCommitStatus',
  GitHubCommitStatus,
  [
    ['a status of a context and a state', status],
    ['a status with a url', { ...status, target_url: 'https://example.test/ci' }],
    ['a status with no url', { ...status, target_url: null }],
  ],
  [
    ['a missing context', without(status, 'context')],
    ['a missing state', without(status, 'state')],
    ['a target_url that is a number', { ...status, target_url: 7 }],
  ],
);

const opened = {
  html_url: 'https://github.com/alice/web/pull/12',
  user: { login: 'alice' },
  state: 'open',
  head: { ref: 'foedrum/1', sha, repo: { full_name: 'alice/web' } },
};

describeSchema(
  'GitHubOpenedPullRequest',
  GitHubOpenedPullRequest,
  [
    ['an open pull request', opened],
    ['a closed pull request', { ...opened, state: 'closed' }],
    ['a pull request of a deleted account', { ...opened, user: null }],
    [
      'a pull request whose head repository was deleted',
      { ...opened, head: { ...opened.head, repo: null } },
    ],
  ],
  [
    ['a missing html_url', without(opened, 'html_url')],
    ['a missing user', without(opened, 'user')],
    ['a state that is a number', { ...opened, state: 1 }],
    ['a missing state', without(opened, 'state')],
    ['a missing head', without(opened, 'head')],
    ['a head without a ref', { ...opened, head: { sha, repo: null } }],
    ['a head without a sha', { ...opened, head: { ref: 'foedrum/1', repo: null } }],
    ['a head without a repo key', { ...opened, head: { ref: 'foedrum/1', sha } }],
    ['a head repository without a full_name', { ...opened, head: { ...opened.head, repo: {} } }],
  ],
);

describeSchema(
  'GitHubValidationErrors',
  GitHubValidationErrors,
  [
    ['errors with messages', { errors: [{ message: 'A pull request already exists' }] }],
    ['no errors', { errors: [] }],
  ],
  [
    ['a missing errors', { message: 'Validation Failed' }],
    ['an error without a message', { errors: [{ code: 'invalid' }] }],
    ['errors that are no list', { errors: 'invalid' }],
  ],
);

const comment = { id: 8 };

describeSchema(
  'GitHubComment',
  GitHubComment,
  [
    ['a comment of an id alone', comment],
    [
      'a comment with every field',
      { ...comment, user: { login: 'alice' }, body: 'Hi', node_id: 'IC_1' },
    ],
    ['a comment of a deleted account', { ...comment, user: null }],
  ],
  [
    ['id 0', { id: 0 }],
    ['a missing id', { body: 'Hi' }],
    ['an id that is a string', { id: '8' }],
    ['a user without a login', { ...comment, user: {} }],
    ['a body that is a number', { ...comment, body: 7 }],
    ['an empty node id', { ...comment, node_id: '' }],
  ],
);

const orderComment = {
  id: 8,
  body: 'Hi',
  created_at: time,
  author_association: 'OWNER',
};

describeSchema(
  'GitHubOrderComment',
  GitHubOrderComment,
  [
    ['a comment with its body, time and association', orderComment],
    [
      'a comment with its author too',
      { ...orderComment, user: { login: 'alice' }, created_at: timeWithOffset },
    ],
  ],
  [
    ['a missing body', without(orderComment, 'body')],
    ['a missing created_at', without(orderComment, 'created_at')],
    ['a created_at of a date only', { ...orderComment, created_at: '2026-10-23' }],
    ['a missing author_association', without(orderComment, 'author_association')],
    ['id 0', { ...orderComment, id: 0 }],
  ],
);

const activityComment = { ...orderComment, updated_at: timeWithOffset };

describeSchema(
  'GitHubActivityComment',
  GitHubActivityComment,
  [['a comment with when it last changed', activityComment]],
  [
    ['a missing updated_at', orderComment],
    ['an updated_at of a date only', { ...orderComment, updated_at: '2026-10-23' }],
    ['a missing body', without(activityComment, 'body')],
  ],
);

describeSchema(
  'CommentMinimized',
  CommentMinimized,
  [
    ['a hidden comment', { node: { isMinimized: true } }],
    ['a shown comment', { node: { isMinimized: false } }],
  ],
  [
    ['a node that is null, as GraphQL gives for a comment it cannot find', { node: null }],
    ['an isMinimized that is a string', { node: { isMinimized: 'true' } }],
    ['a missing isMinimized', { node: {} }],
    ['a missing node', {}],
  ],
);

describeSchema(
  'MinimizedComment',
  MinimizedComment,
  [['a comment that was hidden', { minimizeComment: { minimizedComment: { isMinimized: true } } }]],
  [
    ['a minimizedComment that is null', { minimizeComment: { minimizedComment: null } }],
    [
      'an isMinimized that is a string',
      { minimizeComment: { minimizedComment: { isMinimized: 'true' } } },
    ],
    ['a missing minimizeComment', {}],
  ],
);

describeSchema(
  'MarkedReady',
  MarkedReady,
  [
    [
      'a pull request no longer a draft',
      { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } },
    ],
  ],
  [
    [
      'a pull request still a draft',
      { markPullRequestReadyForReview: { pullRequest: { isDraft: true } } },
    ],
    [
      'an isDraft that is a string',
      { markPullRequestReadyForReview: { pullRequest: { isDraft: 'false' } } },
    ],
    [
      'the answer of the other change',
      { convertPullRequestToDraft: { pullRequest: { isDraft: false } } },
    ],
  ],
);

describeSchema(
  'ConvertedToDraft',
  ConvertedToDraft,
  [
    [
      'a pull request now a draft',
      { convertPullRequestToDraft: { pullRequest: { isDraft: true } } },
    ],
  ],
  [
    [
      'a pull request not a draft',
      { convertPullRequestToDraft: { pullRequest: { isDraft: false } } },
    ],
    [
      'an isDraft that is a string',
      { convertPullRequestToDraft: { pullRequest: { isDraft: 'true' } } },
    ],
    [
      'the answer of the other change',
      { markPullRequestReadyForReview: { pullRequest: { isDraft: true } } },
    ],
  ],
);

describeSchema(
  'GitHubUser',
  GitHubUser,
  [['a login', { login: 'alice' }]],
  [
    ['an empty login', { login: '' }],
    ['a missing login', {}],
    ['a login that is a number', { login: 7 }],
  ],
);

describeSchema(
  'GitHubRepository',
  GitHubRepository,
  [['a default branch', { default_branch: 'main' }]],
  [
    ['an empty default branch', { default_branch: '' }],
    ['a missing default branch', {}],
    ['a default branch that is null', { default_branch: null }],
  ],
);

describeSchema(
  'GitHubRepositoryVisibility',
  GitHubRepositoryVisibility,
  [
    ['a repository that is private, on an older answer', { private: true }],
    ['a public repository, with its visibility', { private: false, visibility: 'public' }],
  ],
  [
    ['a missing private', { visibility: 'public' }],
    ['a private that is a string', { private: 'false' }],
    ['a visibility that is a number', { private: false, visibility: 1 }],
  ],
);

describeSchema(
  'GitHubFileContents',
  GitHubFileContents,
  [
    ['a file in base64', { encoding: 'base64', content: 'aGk=' }],
    ['a file too large, with encoding none', { encoding: 'none', content: '' }],
  ],
  [
    ['a missing content', { encoding: 'base64' }],
    ['a missing encoding', { content: 'aGk=' }],
    ['a content that is null', { encoding: 'base64', content: null }],
  ],
);
