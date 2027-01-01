// A fake GitHub API behind a `fetch`, for `foedrum serve`'s tests: the issues of each
// repository, its claim refs with their commits, the marks of its issues, its pull requests, which
// a test merges, and its releases, which a test makes as a repository's CI would, answered by
// method and path the way the GitHub layer asks (src/github/), each list a page at a time as
// GitHub's are. No network.

import { createHash } from 'node:crypto';

export interface FakeApiIssue {
  number: number;
  labels: string[];
  author: string;
  assignees?: string[];
  body?: string;
  title?: string;
  state?: 'open' | 'closed';
  /** When it was created; by default a minute after 2026-10-01 per issue number. */
  created?: string;
  /** Its REST id, which the links name it by; by default `idOf` its number. */
  id?: number;
  /** The numbers of its sub-issues, in their order. */
  subIssues?: number[];
  /** The numbers of the issues of its own repository it is blocked by. */
  blockedBy?: number[];
  /** The issues of other repositories it is blocked by, which GitHub lists with its own. */
  blockedByElsewhere?: { repo: string; number: number }[];
  /** Each edit of its body, which GraphQL's `userContentEdits` lists, newest first. */
  edited?: { by: string; at: string }[];
  /** Whether it is a pull request, which GitHub lists among the issues. */
  pullRequest?: boolean;
  /** The milestone it is in; none by default. */
  milestone?: { number: number; title: string };
}

/** The REST id the fake gives an issue that names none: never its number, as on GitHub. */
export const idOf = (number: number): number => 6_000_000_000 + number;

/** The creation time the fake gives an issue that names none: one minute per issue number. */
export const createdOf = (number: number): string =>
  new Date(Date.UTC(2026, 9, 1) + number * 60_000).toISOString();

/**
 * The commit a pull request the fake opened heads: one per number, zero-padded after an `e`, never a
 * commit the fake made (zero-padded from the start), so a test can tell it from them.
 */
export const headOf = (number: number): string => `e${number.toString(16).padStart(39, '0')}`;

/** A comment on an issue, which a test may put there as a person would. */
export interface FakeApiComment {
  id: number;
  author: string;
  body: string;
  /** How its author stands to the repository; by default `OWNER` for the token's login, else `NONE`. */
  association?: string;
  /** When it was made; by default a minute after 2026-10-01 per comment id. */
  created?: string;
  /** When it last changed; by default when it was made. */
  updated?: string;
}

/** The node id GraphQL names a pull request the fake opened by. */
export const pullNode = (pull: { repo: string; number: number }): string =>
  `PR_${pull.repo}#${pull.number}`;

/** The GraphQL id of the issue comment `id`. */
const commentNode = (id: number): string => `IC_${id}`;

/** A pull request the fake opened, as `POST /repos/{owner}/{repo}/pulls` asked for it. */
export interface FakeApiPull {
  repo: string;
  number: number;
  author: string;
  head: string;
  base: string;
  title: string;
  body: string;
  draft?: boolean;
  /** What a read by number says of merging it: null until GitHub worked it out; by default true. */
  mergeable?: boolean | null;
  /** Its merge, once `merge` made it: the merge commit and when it merged. */
  merged?: FakeApiMerge;
  /** Closed without a merge, as a test sets it. */
  closed?: boolean;
  /** Its reviews, as a person submitted them on GitHub, oldest first. */
  reviews?: FakeApiReview[];
  /** Its head commit; by default `headOf` its number. A test moves the head by setting it. */
  sha?: string;
  /** The repository its head branch lives in; by default the repository it merges into. */
  headRepo?: string;
  /** Its labels, which an issue read of it lists and a label request changes. */
  labels?: string[];
  /** The commits GitHub lists of it, as its API gives them; by default none. */
  commits?: unknown[];
  /** The files GitHub lists of it, as its API gives them; by default none. */
  files?: unknown[];
  /** The checks on each of its heads, by sha; a head with no entry has no check run or status. */
  checks?: Record<string, FakeApiHeadChecks>;
}

/** The check runs and commit statuses GitHub lists on one head commit. */
export interface FakeApiHeadChecks {
  /** Check runs; one with no `status` is completed, and one with no `conclusion` succeeded. */
  runs?: { name: string; status?: 'completed' | 'in_progress' | 'queued'; conclusion?: string }[];
  /** Commit statuses, each with the state GitHub names it by. */
  statuses?: { context: string; state: 'success' | 'failure' | 'error' | 'pending' }[];
}

/** The head commit of `pull`: the one a test set, else `headOf` its number. */
const shaOf = (pull: { number: number; sha?: string }): string => pull.sha ?? headOf(pull.number);

/** A review of a pull request: who submitted it, its state as GitHub names it, and its comments. */
export interface FakeApiReview {
  id: number;
  by: string;
  state: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'DISMISSED';
  body: string;
  comments: { path: string; line?: number; body: string }[];
}

/** A merge of a pull request: its merge commit, made where the test merged it, and when. */
export interface FakeApiMerge {
  sha: string;
  at: string;
}

/**
 * A release of a repository, as its CI would make it: a tag on `commit` at `at`, published as a
 * release with `notes`, or with `tagOnly` a tag with no release.
 */
export interface FakeApiRelease {
  tag: string;
  commit: string;
  at: string;
  notes?: string;
  tagOnly?: boolean;
}

/**
 * A `labeled` or `unlabeled` event of an issue, which names its label, or a `renamed` one, which
 * names both titles, as `GET …/issues/{n}/events` lists it.
 */
interface IssueEvent {
  id: number;
  event: string;
  actor: { login: string };
  label?: { name: string };
  rename?: { from: string; to: string };
  created_at: string;
}

/** Who can read a repository, as `GET /repos/{owner}/{repo}` says. */
export type FakeApiVisibility = 'public' | 'private' | 'internal';

/** A milestone of a repository, as a test puts it there. */
export interface FakeApiMilestone {
  number: number;
  title: string;
  /** By default open. */
  state?: 'open' | 'closed';
}

/** An answer to send instead of the fake's own; `hang` never answers until its signal aborts. */
export type Instead = { status: number; body?: unknown; headers?: Record<string, string> } | 'hang';

export interface FakeGitHubApiOptions {
  /** The login of the token. */
  login: string;
  /** The open issues of each repository, by `owner/name` in lower case. */
  issues: Record<string, FakeApiIssue[]>;
  /** Who can read each repository, by `owner/name` in lower case; any other is not found. */
  visibilities?: Record<string, FakeApiVisibility>;
  /** The milestones of each repository, by `owner/name` in lower case; none by default. */
  milestones?: Record<string, FakeApiMilestone[]>;
  /** The answer to send instead for a request, or undefined for the fake's own. */
  instead?: (method: string, url: URL) => Instead | undefined;
  /**
   * The time a change through the API is recorded at: a label added or removed, a new title or body,
   * an edited comment. By default each event gets
   * `createdOf(1000 + its number)`: after every issue and comment time the fake gives by default,
   * never earlier than the event before, and never the day the test runs on.
   */
  clock?: () => Date;
}

export interface FakeGitHubApi {
  fetch: typeof globalThis.fetch;
  /** Every request, as `<METHOD> <path and query>`. */
  readonly requests: string[];
  /** Each request for a repository's pull request listing that it answered 304, as `requests` names it. */
  readonly notModified: string[];
  /** The claim refs there now, as `<repo> <ref>`, with the commit each points at. */
  readonly refs: Map<string, string>;
  /** Every claim ref ever created, as `<repo> <ref>`. */
  readonly created: string[];
  /** Every pull request opened, in order. */
  readonly pulls: FakeApiPull[];
  /** The comments on each issue, by `<repo>#<n>` in lower case. */
  readonly comments: Map<string, FakeApiComment[]>;
  /** The labels made in each repository, by `owner/name` in lower case. */
  readonly labels: Map<string, Set<string>>;
  issue(repo: string, number: number): FakeApiIssue | undefined;
  /** The issues of each repository, those opened through the API included. */
  readonly issues: Record<string, FakeApiIssue[]>;
  /** Merges the pull request `repo#number` it opened, as a person would on GitHub. */
  merge(repo: string, number: number, merged: FakeApiMerge): void;
  /** Releases `repo`, holding every merge of it made before. */
  release(repo: string, release: FakeApiRelease): void;
  /** Submits `review` on the pull request `repo#number` it opened, as a person would on GitHub. */
  review(repo: string, number: number, review: FakeApiReview): void;
  /** Adds `label` to the issue `repo#number` as `by` would on GitHub, which records who did. */
  label(repo: string, number: number, label: string, by: string): void;
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

const notFound = (): Response => json(404, { message: 'Not Found' });

/**
 * One page of `items`, as `per_page` (30 by default, at most 100) and `page` ask, with a `Link`
 * to the next page when there is one, as GitHub pages a list.
 */
const paged = (url: URL, items: readonly unknown[]): Response => {
  const size = Math.min(100, Number(url.searchParams.get('per_page') ?? '30'));
  const page = Number(url.searchParams.get('page') ?? '1');
  const shown = items.slice((page - 1) * size, page * size);
  if (page * size >= items.length) return json(200, shown);
  const next = new URL(url);
  next.searchParams.set('page', String(page + 1));
  return json(200, shown, { link: `<${next}>; rel="next"` });
};

export const fakeGitHubApi = (options: FakeGitHubApiOptions): FakeGitHubApi => {
  const { login } = options;
  const requests: string[] = [];
  const notModified: string[] = [];
  const refs = new Map<string, string>();
  const created: string[] = [];
  // The message of each commit made.
  const messages = new Map<string, string>();
  const comments = new Map<string, FakeApiComment[]>();
  // The node ids of the comments GraphQL hid as outdated.
  const minimized = new Set<string>();
  // A comment as GitHub answers it: Foedrum posts with gh's login, so its own read as `OWNER`.
  const asComment = ({ id, author, body, association, created, updated }: FakeApiComment) => ({
    id,
    node_id: commentNode(id),
    user: { login: author },
    body,
    author_association: association ?? (author === login ? 'OWNER' : 'NONE'),
    created_at: created ?? createdOf(id),
    updated_at: updated ?? created ?? createdOf(id),
  });
  const labels = new Map<string, Set<string>>();
  // The releases of each repository, in the order made, each with the merges made before it.
  const releases = new Map<string, (FakeApiRelease & { held: string[] })[]>();
  const releasesOf = (repo: string) => releases.get(repo.toLowerCase()) ?? [];
  /** The one of `made` with the latest date, or undefined when there is none. */
  const newest = <T extends { at: string }>(made: readonly T[]): T | undefined =>
    made.reduce<T | undefined>(
      (latest, each) =>
        latest === undefined || Date.parse(each.at) > Date.parse(latest.at) ? each : latest,
      undefined,
    );
  let ids = 0;
  let commits = 0;
  const repoIssues = (repo: string): FakeApiIssue[] => options.issues[repo.toLowerCase()] ?? [];
  // The number after every issue and pull request of a repository: GitHub numbers both in one
  // sequence per repository.
  const nextNumber = (key: string): number =>
    Math.max(
      0,
      ...repoIssues(key).map((each) => each.number),
      ...pulls.filter((pull) => pull.repo === key).map((pull) => pull.number),
    ) + 1;
  /** The milestone `number` of `repo`, as one of its issues is in it. */
  const milestoneOf = (repo: string, number: number) => {
    const made = options.milestones?.[repo.toLowerCase()]?.find((each) => each.number === number);
    return made === undefined
      ? repoIssues(repo).find((each) => each.milestone?.number === number)?.milestone
      : { number: made.number, title: made.title };
  };
  // The milestones a test put there, listed by state and closed, as GitHub's endpoints do.
  const onMilestones = (
    method: string,
    url: URL,
    repo: string,
    number: string | undefined,
    body: unknown,
  ): Response => {
    const all = options.milestones?.[repo.toLowerCase()] ?? [];
    const asMilestone = ({ number, title, state = 'open' }: FakeApiMilestone) => {
      const held = repoIssues(repo).filter((each) => each.milestone?.number === number);
      const open = held.filter((each) => (each.state ?? 'open') === 'open').length;
      return { number, title, state, open_issues: open, closed_issues: held.length - open };
    };
    if (number === undefined) {
      if (method !== 'GET') return notFound();
      const state = url.searchParams.get('state') ?? 'open';
      const listed = all.filter((each) => state === 'all' || (each.state ?? 'open') === state);
      return paged(url, listed.map(asMilestone));
    }
    const found = all.find((each) => each.number === Number(number));
    if (found === undefined) return notFound();
    if (method === 'PATCH') {
      const { state } = body as { state?: 'open' | 'closed' };
      if (state !== undefined) found.state = state;
    } else if (method !== 'GET') return notFound();
    return json(200, asMilestone(found));
  };
  // An issue opened through the API.
  const openIssue = (
    repo: string,
    fields: { title?: string; body?: string; labels?: string[]; milestone?: number },
  ): FakeApiIssue => {
    const key = repo.toLowerCase();
    const listed = options.issues[key] ?? [];
    options.issues[key] = listed;
    const milestone =
      fields.milestone === undefined ? undefined : milestoneOf(key, fields.milestone);
    const made: FakeApiIssue = {
      number: nextNumber(key),
      labels: [...(fields.labels ?? [])],
      author: login,
      title: fields.title ?? '',
      body: fields.body ?? '',
      state: 'open',
      ...(milestone === undefined ? {} : { milestone }),
    };
    listed.push(made);
    return made;
  };
  const issue = (repo: string, number: number) =>
    repoIssues(repo).find((each) => each.number === number);
  // What GitHub's issue objects carry of the "blocked by" links: how many blockers there are and
  // how many are open, which `blocked_by` counts alone (trackers.md).
  const summaryOf = (repo: string, found: FakeApiIssue) => {
    const linked = [
      ...(found.blockedBy ?? []).map((number) => ({ repo, number })),
      ...(found.blockedByElsewhere ?? []),
    ];
    const open = linked.filter(
      (each) => (issue(each.repo, each.number)?.state ?? 'open') === 'open',
    );
    return {
      blocked_by: open.length,
      total_blocked_by: linked.length,
      blocking: 0,
      total_blocking: 0,
    };
  };
  const asIssue = (repo: string, found: FakeApiIssue) => ({
    id: found.id ?? idOf(found.number),
    number: found.number,
    state: found.state ?? 'open',
    user: { login: found.author },
    labels: found.labels.map((name) => ({ name })),
    assignees: (found.assignees ?? []).map((assignee) => ({ login: assignee })),
    body: found.body ?? null,
    created_at: found.created ?? createdOf(found.number),
    repository_url: `https://api.github.com/repos/${repo}`,
    ...(found.milestone === undefined ? {} : { milestone: found.milestone }),
    ...(found.title === undefined ? {} : { title: found.title }),
    // GitHub gives a pull request in the issue list no dependencies summary, an issue one.
    ...(found.pullRequest === true
      ? { pull_request: { url: `pulls/${found.number}` } }
      : { issue_dependencies_summary: summaryOf(repo, found) }),
  });
  const labelsOf = (found: FakeApiIssue) => found.labels.map((name) => ({ name }));
  const clock = options.clock ?? (() => new Date(createdOf(1001 + events)));
  // The events of each issue, by `<repo>#<n>` in lower case.
  const history = new Map<string, IssueEvent[]>();
  let events = 0;
  const eventOf = (
    event: string,
    about: Pick<IssueEvent, 'label' | 'rename'>,
    by: string,
    at: string,
  ): IssueEvent => ({ id: ++events, event, actor: { login: by }, ...about, created_at: at });
  // A label the issue was given, or put on by a test since, was added by whoever opened it, when
  // they opened it.
  const historyOf = (repo: string, found: FakeApiIssue): IssueEvent[] => {
    const key = `${repo.toLowerCase()}#${found.number}`;
    const list = history.get(key) ?? [];
    history.set(key, list);
    for (const name of found.labels) {
      if (list.some((each) => each.event === 'labeled' && each.label?.name === name)) continue;
      const at = found.created ?? createdOf(found.number);
      list.push(eventOf('labeled', { label: { name } }, found.author, at));
    }
    return list;
  };
  // Adds the labels the issue does not have yet, each recorded as added by `by` now.
  const addLabels = (repo: string, found: FakeApiIssue, names: string[], by: string): void => {
    const list = historyOf(repo, found);
    for (const name of names) {
      if (found.labels.includes(name)) continue;
      found.labels = [...found.labels, name];
      list.push(eventOf('labeled', { label: { name } }, by, clock().toISOString()));
    }
  };

  // The GraphQL requests of the claim host, a repository's id and a conditional delete, and the
  // release reader's newest tag by its commit's date.
  const graphql = (body: unknown): Response => {
    const { query, variables } = body as { query: string; variables: Record<string, unknown> };
    // The edits of an issue's body.
    if (query.includes('userContentEdits')) {
      const repo = `${variables.owner}/${variables.name}`.toLowerCase();
      const found = repoIssues(repo).find((each) => each.number === variables.number);
      // GraphQL's `issue` resolves no pull request; `issueOrPullRequest` resolves both.
      const field = query.includes('issueOrPullRequest(') ? 'issueOrPullRequest' : 'issue';
      const isPull =
        found?.pullRequest === true ||
        pulls.some((pull) => pull.repo === repo && pull.number === variables.number);
      if (field === 'issue' && isPull) {
        const message = `Could not resolve to an Issue with the number of ${variables.number}.`;
        const errors = [{ type: 'NOT_FOUND', path: ['repository', 'issue'], message }];
        return json(200, { data: { repository: { issue: null } }, errors });
      }
      const nodes = [...(found?.edited ?? [])]
        .reverse()
        .map(({ by, at }) => ({ editedAt: at, editor: { login: by } }));
      const lastEditedAt = nodes[0]?.editedAt ?? null;
      const userContentEdits = { pageInfo: { hasNextPage: false }, nodes };
      return json(200, { data: { repository: { [field]: { lastEditedAt, userContentEdits } } } });
    }
    if (query.includes('refs(refPrefix: "refs/tags/"')) {
      const tag = newest(releasesOf(`${variables.owner}/${variables.name}`));
      const nodes = tag === undefined ? [] : [{ name: tag.tag, target: { committedDate: tag.at } }];
      return json(200, { data: { repository: { refs: { nodes } } } });
    }
    if (query.includes('repository(')) {
      return json(200, { data: { repository: { id: `R_${variables.owner}/${variables.name}` } } });
    }
    // A comment hidden as outdated, and whether one is.
    if (query.includes('minimizeComment')) {
      const { subjectId } = (variables as { input: { subjectId: string } }).input;
      minimized.add(subjectId);
      return json(200, { data: { minimizeComment: { minimizedComment: { isMinimized: true } } } });
    }
    if (query.includes('isMinimized')) {
      return json(200, { data: { node: { isMinimized: minimized.has(String(variables.id)) } } });
    }
    // A pull request marked ready for review, or turned back into a draft.
    const drafting = /markPullRequestReadyForReview|convertPullRequestToDraft/.exec(query)?.[0];
    if (drafting !== undefined) {
      const { pullRequestId } = (variables as { input: { pullRequestId: string } }).input;
      const pull = pulls.find((each) => pullNode(each) === pullRequestId);
      if (pull === undefined) {
        return json(200, { data: null, errors: [{ message: 'Could not resolve to a node' }] });
      }
      pull.draft = drafting === 'convertPullRequestToDraft';
      return json(200, { data: { [drafting]: { pullRequest: { isDraft: pull.draft } } } });
    }
    const { input } = variables as {
      input: { repositoryId: string; refUpdates: { name: string; beforeOid: string }[] };
    };
    const repo = input.repositoryId.slice('R_'.length);
    for (const { name, beforeOid } of input.refUpdates) {
      if (refs.get(`${repo} ${name}`) !== beforeOid) {
        return json(200, { data: null, errors: [{ message: 'Something went wrong' }] });
      }
      refs.delete(`${repo} ${name}`);
    }
    return json(200, { data: { updateRefs: { clientMutationId: null } } });
  };

  // The issue of any repository but `repo` with the REST id `id`, which a "blocked by" link may
  // name: an id is GitHub's, not the repository's.
  const elsewhere = (repo: string, id: number | undefined) =>
    Object.entries(options.issues)
      .filter(([key]) => key !== repo.toLowerCase())
      .flatMap(([key, list]) => list.map((each) => ({ repo: key, found: each })))
      .find(({ found }) => (found.id ?? idOf(found.number)) === id);

  // An issue's sub-issues and "blocked by" links: each names the other issue by its
  // REST id, a number where the id belongs is not found, and a repeated add answers 422.
  const onLinks = (
    method: string,
    url: URL,
    repo: string,
    found: FakeApiIssue,
    what: 'sub_issues' | 'blocked_by',
    body: unknown,
  ): Response => {
    if (what === 'sub_issues') found.subIssues ??= [];
    else found.blockedBy ??= [];
    const linked = (what === 'sub_issues' ? found.subIssues : found.blockedBy) ?? [];
    if (method === 'GET') {
      const listed = linked.flatMap((number) => {
        const each = issue(repo, number);
        return each === undefined ? [] : [asIssue(repo, each)];
      });
      const others = what === 'blocked_by' ? (found.blockedByElsewhere ?? []) : [];
      const listedOthers = others.flatMap((other) => {
        const each = issue(other.repo, other.number);
        return each === undefined ? [] : [asIssue(other.repo, each)];
      });
      return paged(url, [...listed, ...listedOthers]);
    }
    if (method !== 'POST') return notFound();
    const fields = (body ?? {}) as { sub_issue_id?: number; issue_id?: number };
    const id = what === 'sub_issues' ? fields.sub_issue_id : fields.issue_id;
    const other = repoIssues(repo).find((each) => (each.id ?? idOf(each.number)) === id);
    if (other === undefined) {
      const foreign = what === 'blocked_by' ? elsewhere(repo, id) : undefined;
      if (foreign === undefined) return notFound();
      const blockers = found.blockedByElsewhere ?? [];
      const { number } = foreign.found;
      if (blockers.some((each) => each.repo === foreign.repo && each.number === number)) {
        return json(422, {
          message:
            'An error occurred while adding the blocking issue to the issue. Validation failed: Target issue has already been taken',
        });
      }
      found.blockedByElsewhere = [...blockers, { repo: foreign.repo, number }];
      return json(201, asIssue(repo, found));
    }
    if (what === 'sub_issues') {
      const parented = repoIssues(repo).some((each) => each.subIssues?.includes(other.number));
      if (parented) {
        return json(422, {
          message:
            'An error occurred while adding the sub-issue to the parent issue. Issue may not contain duplicate sub-issues and Sub issue may only have one parent',
        });
      }
    } else if (linked.includes(other.number)) {
      return json(422, {
        message:
          'An error occurred while adding the blocking issue to the issue. Validation failed: Target issue has already been taken',
      });
    }
    linked.push(other.number);
    return json(201, asIssue(repo, found));
  };

  const onIssue = (
    method: string,
    url: URL,
    repo: string,
    rest: string,
    body: unknown,
  ): Response => {
    const [, linkedTo, link] =
      /^issues\/(\d+)\/(sub_issues|dependencies\/blocked_by)$/.exec(rest) ?? [];
    if (linkedTo !== undefined) {
      const found = issue(repo, Number(linkedTo));
      if (found === undefined) return notFound();
      const what = link === 'sub_issues' ? 'sub_issues' : 'blocked_by';
      return onLinks(method, url, repo, found, what, body);
    }
    const [, number, what = '', label] =
      /^issues\/(\d+)(?:\/(assignees|labels|comments|events)(?:\/(.+))?)?$/.exec(rest) ?? [];
    const found = issue(repo, Number(number));
    // A pull request is an issue to GitHub's comments, as to its numbers.
    const pull = pulls.some(
      (each) => each.repo === repo.toLowerCase() && each.number === Number(number),
    );
    // And to its issue read, which gives a pull request's title.
    const asIssueOfPull = pulls.find(
      (each) => each.repo === repo.toLowerCase() && each.number === Number(number),
    );
    if (found === undefined && asIssueOfPull !== undefined && method === 'GET' && what === '') {
      return json(200, asPullIssue(asIssueOfPull));
    }
    const ofPull = pull && (what === 'comments' || what === 'labels' || what === 'events');
    if (found === undefined && !ofPull) return notFound();
    const key = `${repo.toLowerCase()}#${Number(number)}`;
    const fieldsOf = (body ?? {}) as { body?: string };
    if (method === 'GET' && what === 'comments') {
      return paged(url, (comments.get(key) ?? []).map(asComment));
    }
    if (method === 'POST' && what === 'comments') {
      const made = { id: ++ids, author: login, body: fieldsOf.body ?? '' };
      comments.set(key, [...(comments.get(key) ?? []), made]);
      return json(201, asComment(made));
    }
    // The labels of a pull request are its own, changed through the issue requests that label.
    const labelled =
      found ??
      (asIssueOfPull !== undefined && (what === 'labels' || what === 'events')
        ? backingOf(asIssueOfPull)
        : undefined);
    if (labelled === undefined) return notFound();
    const fields = (body ?? {}) as {
      assignees?: string[];
      labels?: string[];
      title?: string;
      body?: string;
      state?: 'open' | 'closed';
      milestone?: number | null;
    };
    const target = labelled;
    if (method === 'GET' && what === '') return json(200, asIssue(repo, target));
    if (method === 'GET' && what === 'events') return paged(url, historyOf(repo, target));
    if (method === 'PATCH' && what === '') {
      if (fields.milestone === null) delete target.milestone;
      else if (fields.milestone !== undefined) {
        const milestone = milestoneOf(repo, fields.milestone);
        if (milestone === undefined) {
          return json(422, { message: 'Validation Failed', errors: [{ code: 'invalid' }] });
        }
        target.milestone = milestone;
      }
      if (fields.state !== undefined) target.state = fields.state;
      if (fields.title === undefined && fields.body === undefined) {
        return json(200, asIssue(repo, target));
      }
      // By the token's login, now, as GitHub lists them: a new title is a `renamed` event, a new
      // body one of its edits, and one sent as it was neither.
      const at = clock().toISOString();
      const { title: from = '', body: before = '' } = target;
      const { title: to = from, body: after = before } = fields;
      if (to !== from) {
        historyOf(repo, target).push(eventOf('renamed', { rename: { from, to } }, login, at));
        target.title = to;
      }
      if (after !== before) {
        target.edited = [...(target.edited ?? []), { by: login, at }];
        target.body = after;
      }
      return json(200, { ...asIssue(repo, target), updated_at: at });
    }
    if (method === 'POST' && what === 'assignees') {
      target.assignees = [...(target.assignees ?? []), ...(fields.assignees ?? [])];
      return json(201, asIssue(repo, target));
    }
    if (method === 'POST' && what === 'labels') {
      addLabels(repo, target, fields.labels ?? [], login);
      return json(200, labelsOf(target));
    }
    if (method === 'DELETE' && what === 'labels' && label !== undefined) {
      const name = decodeURIComponent(label);
      if (!target.labels.includes(name)) return json(404, { message: 'Label does not exist' });
      const at = clock().toISOString();
      historyOf(repo, target).push(eventOf('unlabeled', { label: { name } }, login, at));
      target.labels = target.labels.filter((each) => each !== name);
      return json(200, labelsOf(target));
    }
    return notFound();
  };

  // A comment of the repository by its id: read, or its body replaced.
  const onComment = (method: string, repo: string, id: number, body: unknown): Response => {
    const prefix = `${repo.toLowerCase()}#`;
    const found = [...comments.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .flatMap(([, list]) => list)
      .find((comment) => comment.id === id);
    if (found === undefined) return notFound();
    if (method === 'PATCH') {
      found.body = (body as { body?: string }).body ?? '';
      // An edited comment changes now, as on GitHub.
      found.updated = clock().toISOString();
    } else if (method !== 'GET') return notFound();
    return json(200, asComment(found));
  };

  const pulls: FakeApiPull[] = [];
  const stateOf = (pull: FakeApiPull): 'open' | 'closed' =>
    pull.merged === undefined && pull.closed !== true ? 'open' : 'closed';
  // A pull request as GitHub's issue reads and issue list give it: an issue with `pull_request` set.
  const asPullIssue = (pull: FakeApiPull) => ({
    id: idOf(pull.number),
    number: pull.number,
    state: stateOf(pull),
    user: { login: pull.author },
    labels: (pull.labels ?? []).map((name) => ({ name })),
    title: pull.title,
    created_at: createdOf(pull.number),
    repository_url: `https://api.github.com/repos/${pull.repo}`,
    // GitHub gives a pull request in the issue list no dependencies summary.
    pull_request: {},
  });
  // A pull request as an issue the label requests change, with its labels kept on the pull request.
  const backings = new Map<FakeApiPull, FakeApiIssue>();
  const backingOf = (pull: FakeApiPull): FakeApiIssue => {
    const kept = backings.get(pull);
    if (kept !== undefined) return kept;
    const made: FakeApiIssue = {
      number: pull.number,
      author: pull.author,
      title: pull.title,
      body: pull.body,
      state: 'open',
      pullRequest: true,
      get labels() {
        return pull.labels ?? [];
      },
      set labels(names: string[]) {
        pull.labels = names;
      },
    };
    backings.set(pull, made);
    return made;
  };
  const asPull = (pull: FakeApiPull) => ({
    number: pull.number,
    html_url: `https://github.com/${pull.repo}/pull/${pull.number}`,
    state: stateOf(pull),
    user: { login: pull.author },
    title: pull.title,
    body: pull.body,
    created_at: createdOf(pull.number),
    head: { ref: pull.head, sha: shaOf(pull), repo: { full_name: pull.headRepo ?? pull.repo } },
    // As a listing gives it: the branch it merges into.
    base: { ref: pull.base, repo: { full_name: pull.repo } },
    draft: pull.draft === true,
  });
  /** What GitHub says of merging `pull`, on a read by number alone: a listing carries neither. */
  const mergeStateOf = (pull: FakeApiPull) => {
    const mergeable = pull.mergeable === undefined ? true : pull.mergeable;
    const state = mergeable === null ? 'unknown' : mergeable ? 'clean' : 'dirty';
    return { mergeable, mergeable_state: state };
  };
  // The pull requests of a repository: listed by head (`owner:branch`), opened, and read by number,
  // each open on its head with no check run or commit status on it, as a fresh one is on GitHub.
  const onPulls = (method: string, repo: string, url: URL, body: unknown): Response => {
    const ofRepo = pulls.filter((pull) => pull.repo === repo.toLowerCase());
    const [, number] = /\/pulls\/(\d+)$/.exec(url.pathname) ?? [];
    if (number !== undefined) {
      const found = ofRepo.find((pull) => pull.number === Number(number));
      if (found === undefined) return notFound();
      // Its body revised, as the sibling sections of an order's pull requests are.
      const revised = (body ?? {}) as { body?: string };
      if (method === 'PATCH' && revised.body !== undefined) found.body = revised.body;
      else if (method !== 'GET') return notFound();
      const { merged } = found;
      return json(200, {
        ...asPull(found),
        state: stateOf(found),
        merged: merged !== undefined,
        merged_at: merged?.at ?? null,
        merge_commit_sha: merged?.sha ?? null,
        body: found.body,
        draft: found.draft === true,
        ...mergeStateOf(found),
        // Not in the listing, whose ETag the labels a claim adds during a run would change.
        labels: (found.labels ?? []).map((name) => ({ name })),
        node_id: pullNode(found),
        head: {
          ref: found.head,
          sha: shaOf(found),
          repo: { full_name: found.headRepo ?? found.repo },
        },
        // As a read by number gives it: the branch it merges into.
        base: { ref: found.base, repo: { full_name: found.repo } },
        // Its commits and files are listed apart; the fake's pull requests change nothing unless a
        // test gave it some.
        commits: found.commits?.length ?? 0,
        changed_files: found.files?.length ?? 0,
      });
    }
    // Only the open ones, as GitHub lists them unless asked for every state; a merged one is closed.
    const open = ofRepo.filter((pull) => stateOf(pull) === 'open');
    if (method === 'GET') {
      const head = url.searchParams.get('head')?.split(':').slice(1).join(':');
      const listed = url.searchParams.get('state') === 'all' ? ofRepo : open;
      return paged(
        url,
        listed.filter((pull) => head === undefined || pull.head === head).map(asPull),
      );
    }
    const fields = body as Omit<FakeApiPull, 'repo' | 'number' | 'author'>;
    if (open.some((pull) => pull.head === fields.head)) {
      return json(422, { message: 'A pull request already exists' });
    }
    const key = repo.toLowerCase();
    const pull = { repo: key, number: nextNumber(key), author: login, ...fields };
    pulls.push(pull);
    return json(201, asPull(pull));
  };

  // The reviews of a pull request the fake opened, and the comments of one.
  const onReviews = (method: string, url: URL, repo: string, rest: string): Response => {
    const [, number, review] = /^pulls\/(\d+)\/reviews(?:\/(\d+)\/comments)?$/.exec(rest) ?? [];
    const pull = pulls.find(
      (each) => each.repo === repo.toLowerCase() && each.number === Number(number),
    );
    if (method !== 'GET' || pull === undefined) return notFound();
    const reviews = pull.reviews ?? [];
    if (review === undefined) {
      return paged(
        url,
        reviews.map(({ id, by, state, body }) => ({
          id,
          user: { login: by },
          state,
          body,
          commit_id: shaOf(pull),
        })),
      );
    }
    const found = reviews.find(({ id }) => id === Number(review));
    if (found === undefined) return notFound();
    return paged(
      url,
      found.comments.map(({ path, line, body }, at) => ({
        id: found.id * 1000 + at + 1,
        path,
        line: line ?? null,
        body,
      })),
    );
  };

  // The check runs and commit statuses on the head of a pull request the fake opened: the ones its
  // `checks` give that head, none by default.
  const onCommit = (method: string, repo: string, rest: string): Response => {
    const [, sha, what] = /^commits\/([0-9a-f]{40})\/(check-runs|status)$/.exec(rest) ?? [];
    const headed = pulls.some((pull) => pull.repo === repo.toLowerCase() && shaOf(pull) === sha);
    if (method !== 'GET' || !headed || sha === undefined) return notFound();
    const given = pulls
      .filter((pull) => pull.repo === repo.toLowerCase())
      .map((pull) => pull.checks?.[sha])
      .find((checks) => checks !== undefined);
    if (what === 'check-runs') {
      const runs = (given?.runs ?? []).map(({ name, status, conclusion }) => ({
        name,
        status: status ?? 'completed',
        conclusion: (status ?? 'completed') === 'completed' ? (conclusion ?? 'success') : null,
      }));
      return json(200, { total_count: runs.length, check_runs: runs });
    }
    const statuses = given?.statuses ?? [];
    return json(200, {
      state: statuses.length === 0 ? 'pending' : statuses[0]?.state,
      total_count: statuses.length,
      statuses,
    });
  };

  const onGit = (method: string, repo: string, rest: string, body: unknown): Response => {
    if (method === 'POST' && rest === 'git/commits') {
      const sha = String(++commits).padStart(40, '0');
      messages.set(sha, (body as { message: string }).message);
      return json(201, { sha });
    }
    if (method === 'POST' && rest === 'git/refs') {
      const { ref, sha } = body as { ref: string; sha: string };
      if (refs.has(`${repo} ${ref}`)) return json(422, { message: 'Reference already exists' });
      refs.set(`${repo} ${ref}`, sha);
      created.push(`${repo} ${ref}`);
      return json(201, { ref, object: { type: 'commit', sha } });
    }
    if (method === 'GET' && rest.startsWith('git/ref/')) {
      const ref = `refs/${rest.slice('git/ref/'.length)}`;
      const sha = refs.get(`${repo} ${ref}`);
      return sha === undefined ? notFound() : json(200, { ref, object: { type: 'commit', sha } });
    }
    if (method === 'GET' && rest.startsWith('git/commits/')) {
      const sha = rest.slice('git/commits/'.length);
      // A merge commit, as git's data API gives it, with its date.
      const merge = pulls.find(
        (pull) => pull.repo === repo.toLowerCase() && pull.merged?.sha === sha,
      );
      if (merge?.merged !== undefined) {
        const message = `Merge pull request #${merge.number}`;
        return json(200, { sha, message, committer: { date: merge.merged.at } });
      }
      const message = messages.get(sha);
      return message === undefined ? notFound() : json(200, { sha, message });
    }
    return notFound();
  };

  // A repository's latest published release, and how one of its commits stands to a release's tag:
  // its own commit, a merge made before it, or any other, which the tag does not hold.
  const onRelease = (method: string, repo: string, rest: string): Response => {
    if (method !== 'GET') return notFound();
    if (rest === 'releases/latest') {
      const latest = newest(releasesOf(repo).filter((each) => each.tagOnly !== true));
      if (latest === undefined) return notFound();
      return json(200, {
        tag_name: latest.tag,
        html_url: `https://github.com/${repo}/releases/tag/${encodeURIComponent(latest.tag)}`,
        body: latest.notes ?? null,
        published_at: latest.at,
      });
    }
    const [, base = '', head] = /^compare\/(.+)\.\.\.([0-9a-f]{40})$/.exec(rest) ?? [];
    const tagged = releasesOf(repo).find((each) => each.tag === decodeURIComponent(base));
    if (tagged === undefined || head === undefined) return notFound();
    const status =
      head === tagged.commit ? 'identical' : tagged.held.includes(head) ? 'behind' : 'ahead';
    return json(200, { status });
  };

  const answer = (method: string, url: URL, body: unknown): Response => {
    const path = url.pathname;
    if (method === 'GET' && path === '/user') return json(200, { login });
    if (method === 'POST' && path === '/graphql') return graphql(body);
    // A repository itself: who can read it.
    const [, whole] = /^\/repos\/([^/]+\/[^/]+)$/.exec(path) ?? [];
    if (whole !== undefined) {
      const visibility = options.visibilities?.[whole.toLowerCase()];
      if (method !== 'GET' || visibility === undefined) return notFound();
      return json(200, { full_name: whole, private: visibility === 'private', visibility });
    }
    const [, repo = '', rest = ''] = /^\/repos\/([^/]+\/[^/]+)\/(.*)$/.exec(path) ?? [];
    if (method === 'GET' && rest === 'issues') {
      const wanted = url.searchParams.get('labels')?.split(',') ?? [];
      const all = url.searchParams.get('state') === 'all';
      const creator = url.searchParams.get('creator');
      const milestone = url.searchParams.get('milestone');
      // An issue a test gave no time is listed whatever `since` says: the times the fake makes up
      // follow no batch's clock. One given a time was last updated then, or at a later edit of its
      // title or body, as GitHub's `since` reads the update and not the creation.
      const since = url.searchParams.get('since');
      const renamedAt = (number: number) =>
        (history.get(`${repo.toLowerCase()}#${number}`) ?? [])
          .filter(({ event }) => event === 'renamed')
          .map((each) => each.created_at);
      const updated = ({ number, created, edited = [] }: FakeApiIssue) =>
        since === null ||
        created === undefined ||
        [created, ...edited.map(({ at }) => at), ...renamedAt(number)].some(
          (at) => Date.parse(at) >= Date.parse(since),
        );
      const listed = [
        ...repoIssues(repo)
          .filter(updated)
          .filter(
            (each) =>
              milestone === null ||
              (milestone === '*'
                ? each.milestone !== undefined
                : String(each.milestone?.number) === milestone),
          )
          .map((each) => asIssue(repo, each)),
        ...pulls.filter((pull) => pull.repo === repo.toLowerCase()).map(asPullIssue),
      ].filter(
        (each) =>
          (all || each.state === 'open') &&
          (creator === null || each.user.login === creator) &&
          wanted.every((label) => each.labels.some(({ name }) => name === label)),
      );
      return paged(url, listed);
    }
    if (method === 'POST' && rest === 'issues') {
      const fields = body as {
        title?: string;
        body?: string;
        labels?: string[];
        milestone?: number;
      };
      // GitHub refuses a milestone number the repository does not have.
      if (fields.milestone !== undefined && milestoneOf(repo, fields.milestone) === undefined) {
        return json(422, { message: 'Validation Failed', errors: [{ code: 'invalid' }] });
      }
      return json(201, asIssue(repo, openIssue(repo, fields)));
    }
    const [, id] = /^issues\/comments\/(\d+)$/.exec(rest) ?? [];
    if (id !== undefined) return onComment(method, repo, Number(id), body);
    if (rest.startsWith('issues/')) return onIssue(method, url, repo, rest, body);
    const milestoned = /^milestones(?:\/(\d+))?$/.exec(rest);
    if (milestoned !== null) return onMilestones(method, url, repo, milestoned[1], body);
    if (rest.startsWith('git/')) return onGit(method, repo, rest, body);
    if (/^pulls(?:\/\d+)?$/.test(rest)) return onPulls(method, repo, url, body);
    if (/^pulls\/\d+\/reviews/.test(rest)) return onReviews(method, url, repo, rest);
    const [, listed, what] = /^pulls\/(\d+)\/(commits|files)$/.exec(rest) ?? [];
    if (method === 'GET' && what !== undefined) {
      const pull = pulls.find(
        (each) => each.repo === repo.toLowerCase() && each.number === Number(listed),
      );
      return paged(url, (what === 'commits' ? pull?.commits : pull?.files) ?? []);
    }
    if (rest.startsWith('commits/')) return onCommit(method, repo, rest);
    if (rest === 'releases/latest' || rest.startsWith('compare/')) {
      return onRelease(method, repo, rest);
    }
    if (method === 'POST' && rest === 'labels') {
      const { name } = body as { name: string };
      const made = labels.get(repo.toLowerCase()) ?? new Set();
      labels.set(repo.toLowerCase(), made);
      if (made.has(name)) {
        return json(422, { message: 'Validation Failed', errors: [{ code: 'already_exists' }] });
      }
      made.add(name);
      return json(201, { name });
    }
    return notFound();
  };

  const fetch = async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    requests.push(`${method} ${url.pathname}${url.search}`);
    const instead = options.instead?.(method, url);
    if (instead === 'hang') {
      return new Promise<Response>((_, reject) => {
        if (init.signal?.aborted === true) reject(init.signal.reason);
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      });
    }
    if (instead !== undefined) return json(instead.status, instead.body, instead.headers);
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    const answered = answer(method, url, body);
    // The listing of a repository's pull requests carries an ETag, as GitHub's does, and answers
    // 304 to a request that names it: the reads of a pass cost no more than that.
    if (method === 'GET' && /^\/repos\/[^/]+\/[^/]+\/pulls$/.test(url.pathname)) {
      const text = await answered.text();
      const etag = `"${createHash('sha1').update(text).digest('hex')}"`;
      if (new Headers(init.headers).get('if-none-match') === etag) {
        notModified.push(`${method} ${url.pathname}${url.search}`);
        return new Response(null, { status: 304, headers: { etag } });
      }
      const headers = new Headers(answered.headers);
      headers.set('etag', etag);
      return new Response(text, { status: answered.status, headers });
    }
    return answered;
  };
  return {
    fetch: fetch as typeof globalThis.fetch,
    requests,
    notModified,
    refs,
    created,
    pulls,
    comments,
    labels,
    issue,
    issues: options.issues,
    merge: (repo, number, merged) => {
      const pull = pulls.find((each) => each.repo === repo.toLowerCase() && each.number === number);
      if (pull === undefined) throw new Error(`The fake opened no pull request ${repo}#${number}`);
      pull.merged = { ...merged };
    },
    review: (repo, number, review) => {
      const pull = pulls.find((each) => each.repo === repo.toLowerCase() && each.number === number);
      if (pull === undefined) throw new Error(`The fake opened no pull request ${repo}#${number}`);
      pull.reviews = [...(pull.reviews ?? []), review];
    },
    label: (repo, number, label, by) => {
      const found = issue(repo, number);
      if (found === undefined) throw new Error(`The fake has no issue ${repo}#${number}`);
      addLabels(repo, found, [label], by);
    },
    release: (repo, release) => {
      const key = repo.toLowerCase();
      const held = pulls.flatMap((pull) =>
        pull.repo === key && pull.merged !== undefined ? [pull.merged.sha] : [],
      );
      releases.set(key, [...releasesOf(key), { ...release, held }]);
    },
  };
};
