// What the history of a claimed issue or pull request says of it since its approval (docs/design/intake/target-issues.md):
// when each label was added and by whom, and each change of its title, from its events (REST,
// conditional); each edit of its body, which only GraphQL tells; and when each comment was made and last changed.

import type { IssueReplies } from '../engine/broken-replies.ts';
import type { Batch } from '../engine/fold.ts';
import type { NipIssue } from '../engine/nipper.ts';
import {
  type Approval,
  approvedAt,
  approves,
  asksSince,
  type OrderActivity,
  type OrderCheckOptions,
} from '../engine/order-changes.ts';
import { notRewrites } from '../engine/talk-rewrites.ts';
import {
  GitHubActivityComment,
  GitHubCommentEdits,
  GitHubIssue,
  GitHubIssueEdits,
  GitHubIssueEvent,
} from '../schemas/github.ts';
import type { z } from '../schemas/zod.ts';
import { checked, graphqlData, issuePath, labelNames } from './answers.ts';
import type { GitHubClient } from './client.ts';
import { githubLogin } from './login.ts';
import { type OrderIssue, readIssueAs } from './order-text.ts';
import { type GitHubReads, pageSize } from './reads.ts';

// A page of 100 edits, and the time of the latest, which counts by nobody known when no edit of the
// page has it. `issue(number:)` refuses the number of a pull request, which REST reads as an issue;
// both are a `Comment`, the interface that has the edits, as a comment on them is.
const EDITED = `... on Comment {
  lastEditedAt
  userContentEdits(first: 100) { pageInfo { hasNextPage } nodes { editedAt editor { login } } }
}`;
const EDITS = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    issueOrPullRequest(number: $number) { ${EDITED} }
  }
}`;
const COMMENT_EDITS = `query($id: ID!) { node(id: $id) { ${EDITED} } }`;

/**
 * Who made each edit GitHub tells of one text, and when. The latest counts even when the history
 * lists none at its time, past its first page or left out of it, by nobody known.
 */
const editsOf = ({
  lastEditedAt,
  userContentEdits,
}: z.infer<typeof GitHubCommentEdits>['node']): OrderActivity['edited'] => {
  const edited = userContentEdits.nodes.map(({ editedAt, editor }) => ({
    by: editor?.login,
    at: editedAt,
  }));
  const listed = (at: string) => edited.some((edit) => Date.parse(edit.at) === Date.parse(at));
  return lastEditedAt === null || listed(lastEditedAt)
    ? edited
    : [...edited, { by: undefined, at: lastEditedAt }];
};

/**
 * Reads the events of `repo#issue`, every page: when each label was added and by whom, and each
 * change of its title and what it was before, oldest first.
 */
export const githubOrderEvents =
  (reads: GitHubReads) =>
  async (
    repo: string,
    issue: number,
    signal?: AbortSignal,
  ): Promise<{
    labelled: OrderActivity['labelled'];
    renamed: (OrderActivity['renamed'][number] & { from: string })[];
  }> => {
    const path = issuePath(repo, issue);
    const happened = `the events of ${repo}#${issue}`;
    const events = (await reads.pages(`${path}/events?per_page=100`, happened, signal))
      .map((item) => checked(GitHubIssueEvent, item, happened))
      .sort((one, other) => one.id - other.id);
    const timed = (event: string) =>
      events
        .filter((each) => each.event === event)
        .map(({ actor, created_at: at, label, rename }) => {
          if (at === undefined)
            throw new Error(`${happened} has a ${event} event without its time`);
          return { by: actor?.login, at, label: label?.name, from: rename?.from };
        });
    const labelled = timed('labeled').map(({ label, by, at }) => {
      if (label === undefined) throw new Error(`${happened} has a labeled event without its label`);
      return { label, by, at };
    });
    const renamed = timed('renamed').map(({ by, at, from }) => {
      if (from === undefined) throw new Error(`${happened} has a renamed event without its titles`);
      return { by, at, from };
    });
    return { labelled, renamed };
  };

/**
 * Reads when a claimed order's issue was last approved, from its label events, whose comments
 * then reach its brewers; undefined for a Brewery order, or one never approved.
 */
export const githubOrderApproval =
  (reads: GitHubReads, { users, filterOf }: Pick<OrderCheckOptions, 'users' | 'filterOf'>) =>
  async (batch: Batch, signal?: AbortSignal): Promise<Approval | undefined> => {
    const { repo, issue } = batch;
    if (repo === undefined) return undefined;
    const { labelled } = await githubOrderEvents(reads)(repo, issue, signal);
    return approvedAt(batch, { labelled }, filterOf(repo), users);
  };

/**
 * Reads the title of the issue `batch` brews in its repository, or in `brewery` for a Brewery
 * issue. A claimed issue's is the last one the order check asks nothing about, whatever it was
 * renamed to since: a pull request may open long after that check, and a refusal would hold it
 * until its deadline.
 */
export const githubOrderTitle =
  (
    reads: GitHubReads,
    brewery: string,
    { users, filterOf }: Pick<OrderCheckOptions, 'users' | 'filterOf'>,
  ) =>
  async (batch: Batch, signal?: AbortSignal): Promise<string> => {
    const { repo, issue } = batch;
    const { title = '' } = await readIssueAs(reads, brewery, batch, GitHubIssue, signal);
    if (repo === undefined) return title;
    // Read after the title, so a rename the title holds is among them.
    const { labelled, renamed } = await githubOrderEvents(reads)(repo, issue, signal);
    const since = asksSince(batch, approvedAt(batch, { labelled }, filterOf(repo), users));
    const others = renamed.filter(notRewrites(batch.approvedEdits, 'title'));
    return others.find(({ at }) => !approves(since, at))?.from ?? title;
  };

/** Every comment of `repo#issue`, every page. */
const commentsOf = async (
  reads: GitHubReads,
  repo: string,
  issue: number,
  signal: AbortSignal | undefined,
) => {
  const said = `the comments of ${repo}#${issue}`;
  const path = `${issuePath(repo, issue)}/comments?per_page=${pageSize}`;
  return (await reads.pages(path, said, signal)).map((item) =>
    checked(GitHubActivityComment, item, said),
  );
};

/** What a comment says, who wrote it, and when it was made and last changed. */
const saidIn = ({
  id,
  user,
  created_at: created,
  updated_at: updated,
  body,
}: z.infer<typeof GitHubActivityComment>) => ({ id, by: user?.login, created, updated, body });

/** Reads the comments of `repo#issue` for a reply among them. */
export const githubIssueComments =
  (reads: GitHubReads): IssueReplies =>
  async (repo, issue, signal) =>
    (await commentsOf(reads, repo, issue, signal)).map(saidIn);

/** The activity of `repo#issue`, and the GraphQL id of each comment GitHub names one for. */
const readActivity =
  (reads: GitHubReads, client: Pick<GitHubClient, 'graphql'>) =>
  async (
    repo: string,
    issue: number,
    signal?: AbortSignal,
  ): Promise<{ activity: OrderActivity; nodes: ReadonlyMap<number, string> }> => {
    const { labelled, renamed: renames } = await githubOrderEvents(reads)(repo, issue, signal);
    const renamed = renames.map(({ by, at }) => ({ by, at }));

    const editing = `the edits of ${repo}#${issue}`;
    const [owner, name] = repo.split('/');
    const answer = await client.graphql(EDITS, { owner, name, number: issue }, signal);
    const found = checked(GitHubIssueEdits, graphqlData(answer, editing), editing).repository
      .issueOrPullRequest;
    const edited = editsOf(found);

    const nodes = new Map<number, string>();
    const comments = (await commentsOf(reads, repo, issue, signal)).map((comment) => {
      if (comment.node_id !== undefined) nodes.set(comment.id, comment.node_id);
      return { ...saidIn(comment), association: comment.author_association };
    });
    const more = found.userContentEdits.pageInfo.hasNextPage ? { moreEdits: true as const } : {};
    return { activity: { labelled, renamed, edited, ...more, comments }, nodes };
  };

/** Reads the activity of `repo#issue` the order check compares with its approval. */
export const githubOrderActivity =
  (reads: GitHubReads, client: Pick<GitHubClient, 'graphql'>) =>
  async (repo: string, issue: number, signal?: AbortSignal): Promise<OrderActivity> =>
    (await readActivity(reads, client)(repo, issue, signal)).activity;

/** Who made each edit of a comment, undefined for one GitHub does not name or list. */
const commentEditors = async (
  client: Pick<GitHubClient, 'graphql'>,
  id: string | undefined,
  what: string,
  signal: AbortSignal | undefined,
): Promise<(string | undefined)[]> => {
  if (id === undefined) throw new Error(`GitHub's answer to ${what} has no node id`);
  const answer = await client.graphql(COMMENT_EDITS, { id }, signal);
  const { node } = checked(GitHubCommentEdits, graphqlData(answer, what), what);
  const editors = editsOf(node).map(({ by }) => by);
  return node.userContentEdits.pageInfo.hasNextPage ? [...editors, undefined] : editors;
};

/** Reads what decides whether the Barkeeper may have an issue with no batch ordered. */
export const githubNipIssue =
  (reads: GitHubReads, client: GitHubClient, brewery: string) =>
  async (order: OrderIssue, signal?: AbortSignal): Promise<NipIssue> => {
    const found = await readIssueAs(reads, brewery, order, GitHubIssue, signal);
    const { issue, repo = brewery } = order;
    const { activity, nodes } = await readActivity(reads, client)(repo, issue, signal);
    const comments: NipIssue['comments'][number][] = [];
    for (const comment of activity.comments) {
      if (comment.updated === comment.created) {
        comments.push(comment);
        continue;
      }
      const what = `the edits of comment ${comment.id} of ${repo}#${issue}`;
      const editors = await commentEditors(client, nodes.get(comment.id), what, signal);
      comments.push({ ...comment, editors });
    }
    return {
      ...activity,
      comments,
      author: found.user?.login,
      state: found.state,
      pullRequest: found.pull_request !== undefined,
      labels: labelNames(found.labels),
      body: found.body ?? '',
      login: await githubLogin(client, signal),
    };
  };
