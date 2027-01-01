// What Foedrum reads of GitHub's answers: a regression test of what each schema of
// src/schemas/github.ts accepts and refuses, parsed from synthetic answers. Each schema has the
// answers GitHub gives and, beside them, near misses: the answer with one field gone, one of the
// wrong kind, or one past a limit, each refused at the path of that field. GitHub adds fields
// freely, so an unknown field is never one.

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
  GitHubWorkflowRun,
  GitHubWrappedPage,
  GitRef,
  MarkedReady,
  MinimizedComment,
  RepositoryId,
} from '../../src/schemas/github.ts';
import { type Refused, type RefusingSchema, refusesAt } from '../helpers/schema-refusals.ts';

type Schema = RefusingSchema & { parse: (value: unknown) => unknown };
/** An answer a schema accepts, and what it parses to when that differs from the answer. */
type Accepted = [name: string, answer: unknown, parsed?: unknown];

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
    refusesAt(schema, refused);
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
    ['a SHA-256 commit id', { sha: sha256 }, ['sha']],
    ['a sha of 39 characters', { sha: 'a'.repeat(39) }, ['sha']],
    ['a sha in capitals', { sha: 'A'.repeat(40) }, ['sha']],
    ['a sha that is not hex', { sha: 'g'.repeat(40) }, ['sha']],
    ['a missing sha', { message: 'claim' }, ['sha']],
    ['a message that is no string', { sha, message: 7 }, ['message']],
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
      ['object', 'sha'],
    ],
    ['a missing object', { ref: 'refs/heads/main' }, ['object']],
    ['an object without a type', { ref: 'refs/heads/main', object: { sha } }, ['object', 'type']],
    [
      'an object without a sha',
      { ref: 'refs/heads/main', object: { type: 'commit' } },
      ['object', 'sha'],
    ],
    ['a missing ref', { object: { type: 'commit', sha } }, ['ref']],
    // A partial ref name gives a list, never one ref.
    [
      'the list a partial name gives',
      [{ ref: 'refs/heads/main', object: { type: 'commit', sha } }],
      [],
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
    ['an object', { items: [] }, []],
    ['null', null, []],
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
    ['a list', [], []],
    ['null', null, []],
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
    ['a missing message', { status: '404' }, ['message']],
    ['a message that is no string', { message: 404 }, ['message']],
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
    ['a missing errors', { message: 'Validation Failed' }, ['errors']],
    ['errors that are no list', { errors: { code: 'invalid' } }, ['errors']],
    ['an error without a code', { errors: [{ message: 'invalid' }] }, ['errors', 0, 'code']],
    ['an error with a code that is no string', { errors: [{ code: 1 }] }, ['errors', 0, 'code']],
  ],
);

describeSchema(
  'RepositoryId',
  RepositoryId,
  [['a repository id', { repository: { id: 'R_kgDOA' } }]],
  [
    ['an empty id', { repository: { id: '' } }, ['repository', 'id']],
    ['an id that is a number', { repository: { id: 7 } }, ['repository', 'id']],
    ['a missing id', { repository: {} }, ['repository', 'id']],
    [
      'a repository that is null, as GraphQL gives for one it cannot find',
      { repository: null },
      ['repository'],
    ],
    ['a missing repository', {}, ['repository']],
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
        milestone: { number: 2, title: 'M1' },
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
    ['number 0', { ...issue, number: 0 }, ['number']],
    ['a fractional number', { ...issue, number: 1.5 }, ['number']],
    ['a missing number', without(issue, 'number'), ['number']],
    ['a state that is neither open nor closed', { ...issue, state: 'merged' }, ['state']],
    ['a missing state', without(issue, 'state'), ['state']],
    ['a missing user', without(issue, 'user'), ['user']],
    ['a user without a login', { ...issue, user: {} }, ['user', 'login']],
    ['a missing labels', without(issue, 'labels'), ['labels']],
    ['a label object without a name', { ...issue, labels: [{ id: 1 }] }, ['labels', 0]],
    ['a label that is a number', { ...issue, labels: [7] }, ['labels', 0]],
    ['a milestone without a title', { ...issue, milestone: { number: 2 } }, ['milestone', 'title']],
    [
      'a milestone numbered 0',
      { ...issue, milestone: { number: 0, title: 'M1' } },
      ['milestone', 'number'],
    ],
    [
      'a milestone with a fractional number',
      { ...issue, milestone: { number: 1.5, title: 'M1' } },
      ['milestone', 'number'],
    ],
    ['an assignee without a login', { ...issue, assignees: [{}] }, ['assignees', 0, 'login']],
    ['a title that is a number', { ...issue, title: 7 }, ['title']],
    ['a body that is a number', { ...issue, body: 7 }, ['body']],
  ],
);

describeSchema(
  'GitHubIssueWithId',
  GitHubIssueWithId,
  [['an issue with its REST id', { ...issue, id: 9001 }]],
  [
    ['an issue without its id', issue, ['id']],
    ['an id of 0', { ...issue, id: 0 }, ['id']],
    ['an id that is a string', { ...issue, id: '9001' }, ['id']],
    [
      'an id beside an issue without its number',
      { ...without(issue, 'number'), id: 9001 },
      ['number'],
    ],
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
    [
      'an issue without a summary',
      without(listed, 'issue_dependencies_summary'),
      ['issue_dependencies_summary'],
    ],
    ['a missing creation time', without(listed, 'created_at'), ['created_at']],
    ['a creation time of a date only', { ...listed, created_at: '2026-10-23' }, ['created_at']],
    ['a creation time that is no date', { ...listed, created_at: 'yesterday' }, ['created_at']],
    [
      'a summary of negative blocked_by',
      { ...listed, issue_dependencies_summary: { blocked_by: -1 } },
      ['issue_dependencies_summary', 'blocked_by'],
    ],
    [
      'a summary of fractional blocked_by',
      { ...listed, issue_dependencies_summary: { blocked_by: 0.5 } },
      ['issue_dependencies_summary', 'blocked_by'],
    ],
    [
      'a summary without blocked_by',
      { ...listed, issue_dependencies_summary: {} },
      ['issue_dependencies_summary', 'blocked_by'],
    ],
    ['an issue of a number 0', { ...listed, number: 0 }, ['number']],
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
    ['a missing repository_url', without(blocker, 'repository_url'), ['repository_url']],
    ['a repository_url that is no string', { ...blocker, repository_url: 7 }, ['repository_url']],
    ['a state that is neither open nor closed', { ...blocker, state: 'merged' }, ['state']],
    ['a missing state', without(blocker, 'state'), ['state']],
    ['number 0', { ...blocker, number: 0 }, ['number']],
    ['a missing number', without(blocker, 'number'), ['number']],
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
    ['id 0', { ...event, id: 0 }, ['id']],
    ['a missing id', without(event, 'id'), ['id']],
    ['a missing event', without(event, 'event'), ['event']],
    ['a label without a name', { ...event, label: {} }, ['label', 'name']],
    ['a label that is null', { ...event, label: null }, ['label']],
    ['an actor without a login', { ...event, actor: {} }, ['actor', 'login']],
    ['a time of a date only', { ...event, created_at: '2026-10-23' }, ['created_at']],
    ['a time that is null', { ...event, created_at: null }, ['created_at']],
  ],
);

const edits = {
  repository: {
    issueOrPullRequest: {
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
  repository: { issueOrPullRequest: { ...edits.repository.issueOrPullRequest, ...issueFields } },
});
const editsOf = (userContentEdits: Record<string, unknown>): unknown =>
  editsWith({
    userContentEdits: {
      ...edits.repository.issueOrPullRequest.userContentEdits,
      ...userContentEdits,
    },
  });
const issuePath = ['repository', 'issueOrPullRequest'];
const contentEdits = [...issuePath, 'userContentEdits'];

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
    [
      'a missing lastEditedAt',
      editsWith({ lastEditedAt: undefined }),
      [...issuePath, 'lastEditedAt'],
    ],
    [
      'a lastEditedAt of a date only',
      editsWith({ lastEditedAt: '2026-10-23' }),
      [...issuePath, 'lastEditedAt'],
    ],
    [
      'a missing hasNextPage',
      editsOf({ pageInfo: {} }),
      [...contentEdits, 'pageInfo', 'hasNextPage'],
    ],
    [
      'a hasNextPage that is a string',
      editsOf({ pageInfo: { hasNextPage: 'false' } }),
      [...contentEdits, 'pageInfo', 'hasNextPage'],
    ],
    ['nodes that are no list', editsOf({ nodes: {} }), [...contentEdits, 'nodes']],
    [
      'an edit without editedAt',
      editsOf({ nodes: [{ editor: null }] }),
      [...contentEdits, 'nodes', 0, 'editedAt'],
    ],
    [
      'an edit of a date only',
      editsOf({ nodes: [{ editedAt: '2026-10-23', editor: null }] }),
      [...contentEdits, 'nodes', 0, 'editedAt'],
    ],
    [
      'an edit without an editor key',
      editsOf({ nodes: [{ editedAt: time }] }),
      [...contentEdits, 'nodes', 0, 'editor'],
    ],
    [
      'an editor without a login',
      editsOf({ nodes: [{ editedAt: time, editor: {} }] }),
      [...contentEdits, 'nodes', 0, 'editor', 'login'],
    ],
    [
      'an issue that is null, as GraphQL gives for one it cannot find',
      { repository: { issue: null } },
      issuePath,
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
    ['a state that is neither open nor closed', { state: 'merged' }, ['state']],
    ['a missing state', { merged: true }, ['state']],
    ['a merged that is a string', { state: 'closed', merged: 'true' }, ['merged']],
    [
      'a merge commit of a SHA-256 id',
      { state: 'closed', merge_commit_sha: sha256 },
      ['merge_commit_sha'],
    ],
    [
      'a merge commit in capitals',
      { state: 'closed', merge_commit_sha: 'A'.repeat(40) },
      ['merge_commit_sha'],
    ],
    ['a draft that is a string', { state: 'open', draft: 'yes' }, ['draft']],
    ['an empty node id', { state: 'open', node_id: '' }, ['node_id']],
    ['a body that is a number', { state: 'open', body: 7 }, ['body']],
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
    ['a missing tag_name', without(release, 'tag_name'), ['tag_name']],
    ['a missing published_at', without(release, 'published_at'), ['published_at']],
    ['a published_at of a date only', { ...release, published_at: '2026-10-23' }, ['published_at']],
    [
      'a published_at that is null, as a draft release has',
      { ...release, published_at: null },
      ['published_at'],
    ],
    ['a html_url that is null', { ...release, html_url: null }, ['html_url']],
    ['a body that is a number', { ...release, body: 7 }, ['body']],
  ],
);

const tagged = (target: unknown, name = 'v1') => ({
  repository: { refs: { nodes: [{ name, target }] } },
});
const commitDate = { committedDate: time };
const tagNodes = ['repository', 'refs', 'nodes'];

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
      tagNodes,
    ],
    [
      'a tag without a name',
      { repository: { refs: { nodes: [{ target: commitDate }] } } },
      [...tagNodes, 0, 'name'],
    ],
    [
      'a tag without a target',
      { repository: { refs: { nodes: [{ name: 'v1' }] } } },
      [...tagNodes, 0, 'target'],
    ],
    ['a tag whose target is null', tagged(null), [...tagNodes, 0, 'target']],
    ['a tag whose target is a string', tagged('v1'), [...tagNodes, 0, 'target']],
    ['nodes that are no list', { repository: { refs: { nodes: {} } } }, tagNodes],
    ['a missing refs', { repository: {} }, ['repository', 'refs']],
    [
      'a repository that is null, as GraphQL gives for one it cannot find',
      { repository: null },
      ['repository'],
    ],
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
    ['a missing committer', {}, ['committer']],
    ['a committer without a date', { committer: {} }, ['committer', 'date']],
    ['a date of a date only', { committer: { date: '2026-10-23' } }, ['committer', 'date']],
    ['a date that is a number', { committer: { date: 1761210000 } }, ['committer', 'date']],
  ],
);

describeSchema(
  'GitHubCompare',
  GitHubCompare,
  ['ahead', 'behind', 'identical', 'diverged'].map(
    (status): Accepted => [`the status ${status}`, { status }],
  ),
  [
    ['a status of none of the four', { status: 'merged' }, ['status']],
    ['a status in capitals', { status: 'Ahead' }, ['status']],
    ['a missing status', { ahead_by: 1 }, ['status']],
  ],
);

describeSchema(
  'GitHubPullRequestHead',
  GitHubPullRequestHead,
  [['a head commit', { head: { sha } }, { head: { sha } }]],
  [
    ['a head of a SHA-256 commit id', { head: { sha: sha256 } }, ['head', 'sha']],
    ['a head without a sha', { head: {} }, ['head', 'sha']],
    ['a missing head', {}, ['head']],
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
    ['a check run of a suite', { ...checkRun, check_suite: { id: 7 } }],
    ['a check run of no suite', { ...checkRun, check_suite: null }],
    ['a check run of an app without a slug', { ...checkRun, app: { slug: null } }],
    ['a check run of an app of no slug key', { ...checkRun, app: {} }],
  ],
  [
    ['a missing name', without(checkRun, 'name'), ['name']],
    ['a missing status', without(checkRun, 'status'), ['status']],
    ['an id that is a string', { ...checkRun, id: '99' }, ['id']],
    ['a slug that is a number', { ...checkRun, app: { slug: 7 } }, ['app', 'slug']],
    ['a conclusion that is a number', { ...checkRun, conclusion: 1 }, ['conclusion']],
    ['an html_url that is a number', { ...checkRun, html_url: 1 }, ['html_url']],
    [
      'a suite whose id is a string',
      { ...checkRun, check_suite: { id: '7' } },
      ['check_suite', 'id'],
    ],
  ],
);

const workflowRun = { check_suite_id: 7, workflow_id: 5, event: 'pull_request', run_number: 12 };

describeSchema(
  'GitHubWorkflowRun',
  GitHubWorkflowRun,
  [
    ['a run of a suite, a workflow, an event and a number', workflowRun],
    ['a run without a suite', without(workflowRun, 'check_suite_id')],
    ['a run of a pull request', { ...workflowRun, pull_requests: [{ number: 12 }] }],
  ],
  [
    ['a suite that is a string', { ...workflowRun, check_suite_id: '7' }, ['check_suite_id']],
    ['a missing workflow', without(workflowRun, 'workflow_id'), ['workflow_id']],
    ['a missing event', without(workflowRun, 'event'), ['event']],
    ['a missing number', without(workflowRun, 'run_number'), ['run_number']],
    [
      'a pull request without a number',
      { ...workflowRun, pull_requests: [{}] },
      ['pull_requests', 0, 'number'],
    ],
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
    ['id 0', { ...review, id: 0 }, ['id']],
    ['a fractional id', { ...review, id: 1.5 }, ['id']],
    ['a missing id', without(review, 'id'), ['id']],
    ['a missing user', without(review, 'user'), ['user']],
    ['a user without a login', { ...review, user: {} }, ['user', 'login']],
    ['a missing state', without(review, 'state'), ['state']],
    ['a body that is a number', { ...review, body: 7 }, ['body']],
    ['a commit_id that is a number', { ...review, commit_id: 7 }, ['commit_id']],
  ],
);

const reviewComment = { id: 5, path: 'src/a.ts', body: 'Rename this' };

describeSchema(
  'GitHubReviewComment',
  GitHubReviewComment,
  [
    ['a comment of a path and a body', reviewComment],
    ['a comment on a line', { ...reviewComment, line: 12 }],
    ['an outdated comment, with no line', { ...reviewComment, line: null }],
  ],
  [
    ['a missing id', without(reviewComment, 'id'), ['id']],
    ['id 0', { ...reviewComment, id: 0 }, ['id']],
    ['a fractional id', { ...reviewComment, id: 1.5 }, ['id']],
    ['a missing path', without(reviewComment, 'path'), ['path']],
    ['a missing body', without(reviewComment, 'body'), ['body']],
    ['a fractional line', { ...reviewComment, line: 1.5 }, ['line']],
    ['a line that is a string', { ...reviewComment, line: '12' }, ['line']],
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
    ['a missing context', without(status, 'context'), ['context']],
    ['a missing state', without(status, 'state'), ['state']],
    ['a target_url that is a number', { ...status, target_url: 7 }, ['target_url']],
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
    ['a missing html_url', without(opened, 'html_url'), ['html_url']],
    ['a missing user', without(opened, 'user'), ['user']],
    ['a state that is a number', { ...opened, state: 1 }, ['state']],
    ['a missing state', without(opened, 'state'), ['state']],
    ['a missing head', without(opened, 'head'), ['head']],
    ['a head without a ref', { ...opened, head: { sha, repo: null } }, ['head', 'ref']],
    [
      'a head without a sha',
      { ...opened, head: { ref: 'foedrum/1', repo: null } },
      ['head', 'sha'],
    ],
    ['a head without a repo key', { ...opened, head: { ref: 'foedrum/1', sha } }, ['head', 'repo']],
    [
      'a head repository without a full_name',
      { ...opened, head: { ...opened.head, repo: {} } },
      ['head', 'repo', 'full_name'],
    ],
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
    ['a missing errors', { message: 'Validation Failed' }, ['errors']],
    ['an error without a message', { errors: [{ code: 'invalid' }] }, ['errors', 0, 'message']],
    ['errors that are no list', { errors: 'invalid' }, ['errors']],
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
    ['id 0', { id: 0 }, ['id']],
    ['a missing id', { body: 'Hi' }, ['id']],
    ['an id that is a string', { id: '8' }, ['id']],
    ['a user without a login', { ...comment, user: {} }, ['user', 'login']],
    ['a body that is a number', { ...comment, body: 7 }, ['body']],
    ['an empty node id', { ...comment, node_id: '' }, ['node_id']],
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
    ['a missing body', without(orderComment, 'body'), ['body']],
    ['a missing created_at', without(orderComment, 'created_at'), ['created_at']],
    ['a created_at of a date only', { ...orderComment, created_at: '2026-10-23' }, ['created_at']],
    [
      'a missing author_association',
      without(orderComment, 'author_association'),
      ['author_association'],
    ],
    ['id 0', { ...orderComment, id: 0 }, ['id']],
  ],
);

const activityComment = { ...orderComment, updated_at: timeWithOffset };

describeSchema(
  'GitHubActivityComment',
  GitHubActivityComment,
  [['a comment with when it last changed', activityComment]],
  [
    ['a missing updated_at', orderComment, ['updated_at']],
    ['an updated_at of a date only', { ...orderComment, updated_at: '2026-10-23' }, ['updated_at']],
    ['a missing body', without(activityComment, 'body'), ['body']],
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
    [
      'a node that is null, as GraphQL gives for a comment it cannot find',
      { node: null },
      ['node'],
    ],
    ['an isMinimized that is a string', { node: { isMinimized: 'true' } }, ['node', 'isMinimized']],
    ['a missing isMinimized', { node: {} }, ['node', 'isMinimized']],
    ['a missing node', {}, ['node']],
  ],
);

describeSchema(
  'MinimizedComment',
  MinimizedComment,
  [['a comment that was hidden', { minimizeComment: { minimizedComment: { isMinimized: true } } }]],
  [
    [
      'a minimizedComment that is null',
      { minimizeComment: { minimizedComment: null } },
      ['minimizeComment', 'minimizedComment'],
    ],
    [
      'an isMinimized that is a string',
      { minimizeComment: { minimizedComment: { isMinimized: 'true' } } },
      ['minimizeComment', 'minimizedComment', 'isMinimized'],
    ],
    ['a missing minimizeComment', {}, ['minimizeComment']],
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
      ['markPullRequestReadyForReview', 'pullRequest', 'isDraft'],
    ],
    [
      'an isDraft that is a string',
      { markPullRequestReadyForReview: { pullRequest: { isDraft: 'false' } } },
      ['markPullRequestReadyForReview', 'pullRequest', 'isDraft'],
    ],
    [
      'the answer of the other change',
      { convertPullRequestToDraft: { pullRequest: { isDraft: false } } },
      ['markPullRequestReadyForReview'],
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
      ['convertPullRequestToDraft', 'pullRequest', 'isDraft'],
    ],
    [
      'an isDraft that is a string',
      { convertPullRequestToDraft: { pullRequest: { isDraft: 'true' } } },
      ['convertPullRequestToDraft', 'pullRequest', 'isDraft'],
    ],
    [
      'the answer of the other change',
      { markPullRequestReadyForReview: { pullRequest: { isDraft: true } } },
      ['convertPullRequestToDraft'],
    ],
  ],
);

describeSchema(
  'GitHubUser',
  GitHubUser,
  [['a login', { login: 'alice' }]],
  [
    ['an empty login', { login: '' }, ['login']],
    ['a missing login', {}, ['login']],
    ['a login that is a number', { login: 7 }, ['login']],
  ],
);

describeSchema(
  'GitHubRepository',
  GitHubRepository,
  [['a default branch', { default_branch: 'main' }]],
  [
    ['an empty default branch', { default_branch: '' }, ['default_branch']],
    ['a missing default branch', {}, ['default_branch']],
    ['a default branch that is null', { default_branch: null }, ['default_branch']],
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
    ['a missing private', { visibility: 'public' }, ['private']],
    ['a private that is a string', { private: 'false' }, ['private']],
    ['a visibility that is a number', { private: false, visibility: 1 }, ['visibility']],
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
    ['a missing content', { encoding: 'base64' }, ['content']],
    ['a missing encoding', { content: 'aGk=' }, ['encoding']],
    ['a content that is null', { encoding: 'base64', content: null }, ['content']],
  ],
);
