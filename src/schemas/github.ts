// What Foedrum reads of GitHub's answers: only the fields it uses, checked, since they come from
// outside the process. Unknown fields are ignored; GitHub adds them freely.

import { CommitSha } from './store.ts';
import { z } from './zod.ts';

/** `POST /repos/{owner}/{repo}/git/commits` and `GET .../git/commits/{sha}`. */
export const GitCommit = z.object({ sha: CommitSha, message: z.string().optional() });

/** `GET /repos/{owner}/{repo}/git/ref/{ref}`: one ref, never the list a partial name gives. */
export const GitRef = z.object({
  ref: z.string(),
  object: z.object({ type: z.string(), sha: CommitSha }),
});

/** One page of a REST list: its items are checked by whoever reads them. */
export const GitHubPage = z.array(z.unknown());

/** One page of a REST list GitHub wraps in an object, such as `{ check_runs: [...] }`. */
export const GitHubWrappedPage = z.record(z.string(), z.unknown());

/** A REST error's body. */
export const GitHubError = z.object({ message: z.string() });

/** GitHub's 422 answer, with a code for each thing it refused (`already_exists`, `invalid`). */
export const GitHubValidationError = z.object({
  errors: z.array(z.object({ code: z.string() })),
});

/** The GraphQL answer to `repository(owner, name) { id }`. */
export const RepositoryId = z.object({ repository: z.object({ id: z.string().min(1) }) });

const Account = z.object({ login: z.string() });

/** One item of `GET /repos/{owner}/{repo}/issues`, or `GET .../issues/{n}`. */
export const GitHubIssue = z.object({
  number: z.number().int().positive(),
  state: z.enum(['open', 'closed']),
  /** null for an account that was deleted since. */
  user: Account.nullable(),
  labels: z.array(z.union([z.string(), z.object({ name: z.string() })])),
  milestone: z
    .object({ title: z.string(), number: z.number().int().positive() })
    .nullable()
    .optional(),
  assignees: z.array(Account).nullable().optional(),
  /** Present when the item is a pull request: GitHub lists them among the issues. */
  pull_request: z.unknown().optional(),
  /** The order's title, which a pull request takes. */
  title: z.string().optional(),
  /** The order's text; null when the issue has none. */
  body: z.string().nullable().optional(),
});

/** One item of `GET /repos/{owner}/{repo}/milestones`. */
export const GitHubMilestone = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  state: z.enum(['open', 'closed']),
});

/** A claimed order's issue with its creation time, which its text's last change counts from. */
export const GitHubOrderIssue = GitHubIssue.extend({
  created_at: z.iso.datetime({ offset: true }),
});

/** An issue with its REST id, which a sub-issue or "blocked by" link names it by. */
export const GitHubIssueWithId = GitHubIssue.extend({ id: z.number().int().positive() });

/** A linked issue of the Brewery's list, which may be of any repository `repository_url` names. */
export const GitHubLinkedIssue = GitHubIssueWithId.extend({ repository_url: z.string() });

/**
 * One item of the intake's listing: with its creation time, its arrival in the queue, and how many
 * open issues it is "blocked by", which decides whether its links are read.
 * GitHub gives an issue the summary and a pull request, which the listing holds too, none.
 */
export const GitHubListedIssue = GitHubIssue.extend({
  created_at: z.iso.datetime({ offset: true }),
  issue_dependencies_summary: z.object({ blocked_by: z.number().int().nonnegative() }).optional(),
}).refine(
  (item) => item.pull_request !== undefined || item.issue_dependencies_summary !== undefined,
  { message: 'An issue carries its dependencies summary', path: ['issue_dependencies_summary'] },
);

/** An issue read for the line that names a pull request whose review missed it. */
export const GitHubUpdatedIssue = GitHubIssue.pick({
  number: true,
  user: true,
  body: true,
  pull_request: true,
}).extend({
  created_at: z.iso.datetime({ offset: true }),
  updated_at: z.iso.datetime({ offset: true }).optional(),
});

/**
 * One item of `GET /repos/{owner}/{repo}/issues/{n}/dependencies/blocked_by`: an issue of any
 * repository, which `repository_url` names.
 */
export const GitHubBlocker = GitHubIssue.pick({ number: true, state: true }).extend({
  repository_url: z.string(),
});

/**
 * One item of `GET /repos/{owner}/{repo}/issues/{n}/events`: what the intake reads of it, and when
 * it happened, which the order check reads. A `labeled` event names its label, a `renamed` one the
 * title before it; its actor is null for an account deleted since.
 */
export const GitHubIssueEvent = z.object({
  id: z.number().int().positive(),
  event: z.string(),
  actor: Account.nullable().optional(),
  label: z.object({ name: z.string() }).optional(),
  rename: z.object({ from: z.string() }).optional(),
  created_at: z.iso.datetime({ offset: true }).optional(),
});

/** GraphQL's answer to the edits of an issue's body, newest first. */
export const GitHubIssueEdits = z.object({
  repository: z.object({
    issueOrPullRequest: z.object({
      lastEditedAt: z.iso.datetime({ offset: true }).nullable(),
      userContentEdits: z.object({
        pageInfo: z.object({ hasNextPage: z.boolean() }),
        nodes: z.array(
          z.object({
            editedAt: z.iso.datetime({ offset: true }),
            /** null for an account that was deleted since. */
            editor: z.object({ login: z.string() }).nullable(),
          }),
        ),
      }),
    }),
  }),
});

/** GraphQL's edits of one comment, by its node id. */
export const GitHubCommentEdits = z.object({
  node: GitHubIssueEdits.shape.repository.shape.issueOrPullRequest,
});

/** `GET /repos/{owner}/{repo}/pulls/{n}`. */
export const GitHubPullRequest = z.object({
  state: z.enum(['open', 'closed']),
  merged: z.boolean().optional(),
  merged_at: z.string().nullable().optional(),
  /** The commit its merge made, which a release must hold. */
  merge_commit_sha: CommitSha.nullable().optional(),
  /** Its description, null when it has none. */
  body: z.string().nullable().optional(),
  /** Whether it is a draft, and the node id GraphQL changes that by. */
  draft: z.boolean().optional(),
  node_id: z.string().min(1).optional(),
});

/**
 * `GET /repos/{owner}/{repo}/pulls/{n}` as far as `foedrum pr` reads it: how it stands, its head
 * commit and branch, its base branch and the account that opened it. Its title and body are left
 * out.
 */
export const GitHubClaimedPullRequest = GitHubPullRequest.pick({
  state: true,
  merged: true,
  merged_at: true,
}).extend({
  user: Account,
  head: z.object({ sha: CommitSha, ref: z.string().min(1) }),
  base: z.object({ ref: z.string().min(1) }),
});

/** An issue as `foedrum show` prints it, a pull request's entry among the issues too. */
export const GitHubShownIssue = GitHubIssue.extend({ title: z.string() });

/** `GET /repos/{owner}/{repo}/pulls/{n}` as far as `foedrum show` reads it. */
export const GitHubShownPullRequest = GitHubPullRequest.pick({
  state: true,
  merged: true,
  draft: true,
}).extend({
  html_url: z.string(),
  title: z.string(),
  labels: z.array(z.object({ name: z.string() })),
  /** null until GitHub has worked it out. */
  mergeable: z.boolean().nullable(),
  changed_files: z.number().int().nonnegative(),
  head: z.object({ sha: CommitSha }),
});

/**
 * `GET /repos/{owner}/{repo}/pulls/{n}` as far as the Dependabot skip reads it: who opened it, the
 * repositories its head and base branches live in (the head's is null once its fork is deleted),
 * and how many commits and files it has. Its title and body are left out.
 */
export const GitHubBumpPullRequest = z.object({
  user: Account,
  head: z.object({ repo: z.object({ full_name: z.string() }).nullable() }),
  base: z.object({ repo: z.object({ full_name: z.string() }) }),
  commits: z.number().int().nonnegative(),
  changed_files: z.number().int().nonnegative(),
});

/**
 * One item of `GET /repos/{owner}/{repo}/pulls` as far as serve's orders read it: its number, the
 * login that opened it (null once that account is deleted), its head commit and whether it is a
 * draft.
 */
export const GitHubListedBump = z.object({
  number: z.int().positive(),
  user: Account.nullable(),
  head: z.object({ sha: CommitSha }),
  draft: z.boolean(),
});

/**
 * One item of `GET /repos/{owner}/{repo}/pulls/{n}/commits`: its author and its committer, each
 * null when GitHub links the commit to no account, and whether GitHub verified its signature.
 */
export const GitHubPullCommit = z.object({
  author: Account.nullable(),
  committer: Account.nullable(),
  commit: z.object({ verification: z.object({ verified: z.boolean() }) }),
});

/** One item of `GET /repos/{owner}/{repo}/pulls/{n}/files`. */
export const GitHubPullFile = z.object({ filename: z.string() });

/** One item of the same list as a change: the lines it adds and deletes. */
export const GitHubPullFileChange = GitHubPullFile.extend({
  additions: z.int().min(0),
  deletions: z.int().min(0),
});

/** `GET /repos/{owner}/{repo}/releases/latest`: its tag and when it was published. */
export const GitHubLatestRelease = z.object({
  tag_name: z.string(),
  /** Its web page and its notes: kept only when they are what they should be. */
  html_url: z.string().optional(),
  body: z.string().nullish(),
  published_at: z.iso.datetime({ offset: true }),
});

/** A commit's date, as GraphQL gives a tag's target. */
const TaggedCommit = z.object({ committedDate: z.iso.datetime({ offset: true }) });

/** The newest tag by its commit's date, as `GraphQL refs(refPrefix: "refs/tags/")` gives it. */
export const GitHubLatestTag = z.object({
  repository: z.object({
    refs: z.object({
      nodes: z
        .array(
          z.object({
            name: z.string(),
            // A lightweight tag's target is its commit, an annotated tag's is a tag of one; a tag
            // of a tree or a blob has neither.
            target: z.union([
              TaggedCommit,
              z.object({ target: TaggedCommit }),
              z.object({}).transform(() => undefined),
            ]),
          }),
        )
        .max(1),
    }),
  }),
});

/** `GET /repos/{owner}/{repo}/git/commits/{sha}`: when it was committed. */
export const GitHubGitCommit = z.object({
  committer: z.object({ date: z.iso.datetime({ offset: true }) }),
});

/** `GET /repos/{owner}/{repo}/compare/{base}...{head}`: how head stands to base. */
export const GitHubCompare = z.object({
  status: z.enum(['ahead', 'behind', 'identical', 'diverged']),
});

/** The same answer, read for how many commits head has that base has not. */
export const GitHubAheadBy = z.object({ ahead_by: z.number().int().nonnegative() });

/** The head of `GET /repos/{owner}/{repo}/pulls/{n}`. */
export const GitHubPullRequestHead = z.object({ head: z.object({ sha: CommitSha }) });

/** One item of `GET /repos/{owner}/{repo}/commits/{sha}/check-runs`. */
export const GitHubCheckRun = z.object({
  /** For a check run of GitHub Actions, the id of its job, whose log can be read. */
  id: z.number().optional(),
  app: z.object({ slug: z.string().nullable().optional() }).nullable().optional(),
  name: z.string(),
  status: z.string(),
  conclusion: z.string().nullable().optional(),
  html_url: z.string().nullable().optional(),
  /** For a check run of GitHub Actions, one per workflow run. */
  check_suite: z.object({ id: z.number() }).nullable().optional(),
});

/**
 * One item of `GET /repos/{owner}/{repo}/actions/runs`: the check suite its jobs are in, and its
 * place among the runs of its workflow, which a rerun keeps. `pull_requests` names every open pull
 * request of its head branch and commit, and none of a fork's.
 */
export const GitHubWorkflowRun = z.object({
  check_suite_id: z.number().optional(),
  workflow_id: z.number(),
  event: z.string(),
  run_number: z.number(),
  pull_requests: z
    .array(z.object({ number: z.number() }))
    .nullable()
    .optional(),
});

/** `GET /repos/{owner}/{repo}/actions/jobs/{job_id}`: the steps of an Actions job, `conclusion` null until one ends. */
export const GitHubJob = z.object({
  // GitHub's job schema does not require `steps`.
  steps: z
    .array(z.object({ name: z.string(), conclusion: z.string().nullable().optional() }))
    .optional(),
});

/**
 * One item of `GET /repos/{owner}/{repo}/pulls/{n}/reviews`: `user` null for a deleted account,
 * `commit_id` null when GitHub has none.
 */
export const GitHubReview = z.object({
  id: z.int().positive(),
  user: Account.nullable(),
  state: z.string(),
  body: z.string().nullable().optional(),
  commit_id: z.string().nullable().optional(),
});

/**
 * One item of `GET /repos/{owner}/{repo}/pulls/{n}/reviews/{id}/comments`: `line` null on an
 * outdated comment or one on the whole file, `in_reply_to_id` the first comment of the thread a
 * reply answers.
 */
export const GitHubReviewComment = z.object({
  id: z.int().positive(),
  path: z.string(),
  line: z.int().nullable().optional(),
  body: z.string(),
  in_reply_to_id: z.int().nullable().optional(),
});

/** One item of the `statuses` of `GET /repos/{owner}/{repo}/commits/{sha}/status`. */
export const GitHubCommitStatus = z.object({
  context: z.string(),
  state: z.string(),
  target_url: z.string().nullable().optional(),
});

/** One item of `GET /repos/{owner}/{repo}/pulls`, or the answer to `POST` there. */
export const GitHubOpenedPullRequest = z.object({
  html_url: z.string(),
  /** null for an account that was deleted since. */
  user: Account.nullable(),
  /** `open` or `closed`, a merged one too. */
  state: z.string(),
  /** `repo` is null when the head's repository was deleted; `sha` is the commit at its head. */
  head: z.object({
    ref: z.string(),
    sha: z.string(),
    repo: z.object({ full_name: z.string() }).nullable(),
  }),
  draft: z.boolean().optional(),
});

/** One item of `GET /repos/{owner}/{repo}/pulls?state=open`, as far as the `open-pull-requests` input reads it. */
export const GitHubListedPullRequest = z.object({
  number: z.int().positive(),
  html_url: z.string(),
  title: z.string(),
  /** null for a pull request with no description. */
  body: z.string().nullable(),
  created_at: z.string(),
  /** null for an account that was deleted since. */
  user: Account.nullable(),
  head: z.object({ ref: z.string() }),
});

/** One item of `GET /repos/{owner}/{repo}/pulls/{n}/files`; `patch` is absent for a binary or a very large file. */
export const GitHubPullRequestFile = z.object({
  filename: z.string(),
  patch: z.string().optional(),
});

/** GitHub's 422 answer with the errors it found in a request, each with its message. */
export const GitHubValidationErrors = z.object({
  errors: z.array(z.object({ message: z.string() })),
});

/** One item of `GET .../issues/{n}/comments`, or the answer to `POST` there. */
export const GitHubComment = z.object({
  id: z.number().int().positive(),
  /** null for an account that was deleted since. */
  user: Account.nullable().optional(),
  body: z.string().optional(),
  /** The comment's GraphQL id, which `minimizeComment` takes. */
  node_id: z.string().min(1).optional(),
});

/** `GET /repos/{owner}/{repo}/pulls/{n}` as a review reads it. */
export const GitHubReviewedPullRequest = GitHubIssue.pick({ title: true, body: true });

/** A comment as an order reads it: GitHub gives all of these, and none may go missing. */
export const GitHubOrderComment = GitHubComment.extend({
  body: z.string(),
  created_at: z.iso.datetime({ offset: true }),
  author_association: z.string(),
});

/** A comment as the order check reads it, with when it last changed. */
export const GitHubActivityComment = GitHubOrderComment.extend({
  updated_at: z.iso.datetime({ offset: true }),
});

/**
 * One page of the review threads of a pull request, as GraphQL gives it: each thread's node id,
 * whether it is resolved, and its comments, the first of which starts it. `author` is null for an
 * account that was deleted since.
 */
export const ReviewThreadsPage = z.object({
  repository: z.object({
    pullRequest: z.object({
      reviewThreads: z.object({
        pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
        nodes: z.array(
          z.object({
            id: z.string().min(1),
            isResolved: z.boolean(),
            comments: z.object({
              nodes: z.array(
                z.object({
                  databaseId: z.int().positive(),
                  body: z.string(),
                  author: z.object({ login: z.string() }).nullable(),
                }),
              ),
            }),
          }),
        ),
      }),
    }),
  }),
});

/** GraphQL's answer to `resolveReviewThread`. */
export const ResolvedThread = z.object({
  resolveReviewThread: z.object({ thread: z.object({ isResolved: z.literal(true) }) }),
});

/** GraphQL's answer to whether a comment is hidden. */
export const CommentMinimized = z.object({ node: z.object({ isMinimized: z.boolean() }) });

/** GraphQL's answer to `minimizeComment`. */
export const MinimizedComment = z.object({
  minimizeComment: z.object({ minimizedComment: z.object({ isMinimized: z.boolean() }) }),
});

/** GraphQL's answer to `markPullRequestReadyForReview`. */
export const MarkedReady = z.object({
  markPullRequestReadyForReview: z.object({ pullRequest: z.object({ isDraft: z.literal(false) }) }),
});

/** GraphQL's answer to `convertPullRequestToDraft`. */
export const ConvertedToDraft = z.object({
  convertPullRequestToDraft: z.object({ pullRequest: z.object({ isDraft: z.literal(true) }) }),
});

/** `GET /user`: the account gh is logged in as. */
export const GitHubUser = z.object({ login: z.string().min(1) });

/** A repository, as far as `foedrum init` reads it. */
export const GitHubRepository = z.object({ default_branch: z.string().min(1) });

/** Whether a repository is public: `GET /repos/{owner}/{repo}`, `visibility` on newer answers. */
export const GitHubRepositoryVisibility = z.object({
  private: z.boolean(),
  visibility: z.string().optional(),
});

/** A file's contents, base64 up to GitHub's 1 MB; a larger file comes with `encoding: none`. */
export const GitHubFileContents = z.object({ encoding: z.string(), content: z.string() });
