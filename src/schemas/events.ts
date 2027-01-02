// Events: the append-only log that state is folded from, and the records they carry
// (docs/design/engine/events.md).

import { HouseYeastSelection } from './house-yeast.ts';
import { PathSafeId, Repo, RepositoryAlias, SessionId } from './ids.ts';
import { MOST_PROPOSALS } from './learning-list.ts';
import { ProposalSource } from './lesson.ts';
import { Effort } from './models.ts';
import {
  BlockerKind,
  KeptFinding,
  MissingCapability,
  MOST_DISPOSITIONS,
  MOST_HANDOVER_LINES,
  MOST_MISSING,
  MOST_MUTANTS,
} from './out-doc.ts';
import { CheckName, RelativePath } from './primitives.ts';
import { RecipeType } from './recipe.ts';
import { MOST_REVIEW_FILES, ReviewEnd } from './review.ts';
import { InfectionVerdict, NonEmpty, Question, StepOutcome } from './step-outcome.ts';
import { CommitSha, EffectKeyText, MAX_CONFLICTS, ScanFinding } from './store.ts';
import { SystemMapEntry } from './system-map.ts';
import { z } from './zod.ts';

// Batch and step ids are path segments on the state branch.
const BatchId = PathSafeId;
const StepId = PathSafeId;
const Attempt = z.int().positive();
const Count = z.int().nonnegative();
const Timestamp = z.iso.datetime();
export const IssueNumber = z.int().positive();

export { Repo };

/** The most issues one approval waits for: each is a link on every issue its plan opens. */
export const MOST_BLOCKERS = 20;

/**
 * An issue an approved plan waits for: the Brewery's, or that of the target repository `repo`, with
 * the alias it had then, which the lines that say the wait name it by.
 */
export const PlanBlocker = z.strictObject({
  issue: IssueNumber,
  repo: Repo.optional(),
  alias: RepositoryAlias.optional(),
});
export type PlanBlocker = z.infer<typeof PlanBlocker>;

/** The longest release notes a release record keeps. */
export const MAX_RELEASE_NOTES_LENGTH = 4000;

/** An https URL without credentials. */
export const HttpsUrl = z
  .url({ protocol: /^https$/ })
  // Checked on the parsed URL: the parser also finds credentials in `HTTPS://`, `https:\\` or `https:/`.
  .refine((url) => {
    const parsed = URL.parse(url); // null when z.url already rejected it; zod runs this anyway
    return parsed?.username === '' && parsed.password === '';
  }, 'Must not contain credentials');

/**
 * The repository and number of `url` when it is a pull request's web URL as GitHub writes it:
 * `https://<host>/<owner>/<name>/pull/<n>`, nothing after the number, written as the URL parser
 * would write it again.
 */
const pullRequestParts = (url: string): { repo: string; number: number } | undefined => {
  const parsed = URL.parse(url);
  if (parsed === null || parsed.href !== url || parsed.protocol !== 'https:') return undefined;
  if (
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.search !== '' ||
    parsed.hash !== ''
  ) {
    return undefined;
  }
  const [, repo = '', number] = /^\/([^/]+\/[^/]+)\/pull\/([1-9]\d*)$/.exec(parsed.pathname) ?? [];
  if (!Repo.safeParse(repo).success) return undefined;
  return { repo, number: Number(number) };
};

/** A pull request's web URL: `https://<host>/<owner>/<name>/pull/<n>`, with a valid `Repo`. */
export const PullRequestUrl = HttpsUrl.refine(
  (url) => pullRequestParts(url) !== undefined,
  'Must be a pull request URL: https://<host>/<owner>/<name>/pull/<n>',
);

/** `owner/name` and the number of the pull request at `url`; throws when it is no `PullRequestUrl`. */
export const pullRequestOf = (url: string): { repo: string; number: number } => {
  const parts = pullRequestParts(url);
  if (parts === undefined) throw new Error(`${url} is not a pull request URL`);
  return parts;
};

/** The most checks a record of a pull request's head keeps. */
export const MAX_HEAD_CHECKS = 100;
/** The longest name of a check on a pull request's head that a record keeps. */
export const MAX_HEAD_CHECK_NAME_LENGTH = 200;
/** The longest link of a check on a pull request's head that a record keeps. */
export const MAX_HEAD_CHECK_URL_LENGTH = 2000;

/**
 * How a check on a pull request's head finished, as GitHub names it: a check run's
 * conclusion or a commit status's state; `unknown` for one Foedrum does not know.
 */
export const CheckConclusion = z.enum([
  'success',
  'neutral',
  'skipped',
  'failure',
  'cancelled',
  'timed_out',
  'action_required',
  'stale',
  'startup_failure',
  'error',
  'unknown',
]);
export type CheckConclusion = z.infer<typeof CheckConclusion>;

/** The most of a check's output a gravity reading keeps: its end, where failures show. */
export const MAX_TAIL_LENGTH = 4000;
/** The most failing tests a reading names, and the longest name it keeps of each. */
export const MOST_FAILING_TESTS = 10;
export const MAX_TEST_NAME_LENGTH = 200;
/** The longest line a record keeps of why a failed job's log could not be read. */
export const MAX_LOG_UNREAD_LENGTH = 200;
/**
 * Why a log is unread when the job left none: GitHub answered 404, or the log came back empty. A
 * cancelled job with either never started, any other reason is a log that may exist.
 */
export const LOG_NOT_KEPT = 'GitHub has no log of it (404)';
export const LOG_EMPTY = 'it came back empty';

/**
 * A failed GitHub Actions job's log as a record keeps it: the end of its failing step up to its
 * first error, read for secrets and cut to a tail, or one line why it could not be read.
 */
export const CheckLog = z.union([
  z.strictObject({ excerpt: z.string().max(MAX_TAIL_LENGTH) }),
  z.strictObject({ unread: z.string().min(1).max(MAX_LOG_UNREAD_LENGTH) }),
]);
export type CheckLog = z.infer<typeof CheckLog>;

/**
 * A finished check on a pull request's head; its link only when it is https; `log` only on one of
 * the first failed checks that is an Actions job; `beforeTests` only on a failed job whose first
 * failed step comes before the repository's named test step.
 */
export const HeadCheck = z.strictObject({
  name: z.string().min(1).max(MAX_HEAD_CHECK_NAME_LENGTH),
  kind: z.enum(['check_run', 'status']),
  conclusion: CheckConclusion,
  url: HttpsUrl.max(MAX_HEAD_CHECK_URL_LENGTH).optional(),
  log: CheckLog.optional(),
  beforeTests: z.literal(true).optional(),
});
export type HeadCheck = z.infer<typeof HeadCheck>;

/** The most failed checks a batch Stuck on its pull request's checks names. */
export const MOST_FAILED_CHECKS = 5;

/** A failed check a batch Stuck on its pull request's checks names. */
export const FailedCheck = HeadCheck.pick({ name: true, conclusion: true, url: true });
export type FailedCheck = z.infer<typeof FailedCheck>;

/**
 * The most reviews a record of an open pull request's requests for changes keeps, and a batch
 * Stuck on them names.
 */
export const MOST_REVIEWS = 5;
/** The most hand steps that wait at once: each later Barkeeper session reads the list. */
export const MOST_HAND_STEPS = 50;
/** The most comments a record keeps of one review, and the longest text of a body or comment. */
export const MOST_REVIEW_COMMENTS = 30;
export const MAX_REVIEW_TEXT_LENGTH = 4000;
/** The longest file path a review comment keeps. */
export const MAX_REVIEW_PATH_LENGTH = 1000;

/** A GitHub review's id, or a send-back note's: a positive whole number. */
export const ReviewId = z.int().positive();

/** A send-back's note has an id above this, which no GitHub review's reaches. */
export const SEND_BACK_IDS = 2 ** 50;

/** How a text names the review `id`: a send-back's note by its number. */
export const reviewName = (id: number): string =>
  id > SEND_BACK_IDS ? `send-back note ${id - SEND_BACK_IDS}` : `review ${id}`;

/**
 * Where a command or answer came from. `once`: the Barkeeper typed it through `foedrum once`, on
 * the engineer's word, so it counts as a person's.
 */
export const Surface = z.enum(['plugin', 'terminal', 'comment', 'dashboard', 'barkeeper', 'once']);
export type Surface = z.infer<typeof Surface>;

/**
 * A comment of a review at its file and, unless outdated or on the whole file, its line: a
 * person's words, untrusted, read for secrets when recorded. Its `id` is the GitHub review comment
 * id, which finds the thread the comment starts.
 */
export const ReviewComment = z.strictObject({
  id: z.int().positive(),
  path: z.string().min(1).max(MAX_REVIEW_PATH_LENGTH),
  line: z.int().positive().optional(),
  body: z.string().min(1).max(MAX_REVIEW_TEXT_LENGTH),
});
export type ReviewComment = z.infer<typeof ReviewComment>;

/**
 * A review that asks for changes, by `by`, someone in the Brewery's `users`: its body,
 * empty when it has none, the commit it reviewed, its comments and how many more it had.
 * With `via`, it is no review of GitHub's but the note `foedrum send-back` typed there.
 */
export const AskedReview = z.strictObject({
  id: ReviewId,
  by: NonEmpty,
  commit: CommitSha.optional(),
  body: z.string().max(MAX_REVIEW_TEXT_LENGTH),
  comments: z.array(ReviewComment).max(MOST_REVIEW_COMMENTS),
  more: z.int().positive().optional(),
  via: Surface.optional(),
});
export type AskedReview = z.infer<typeof AskedReview>;

/**
 * A kind of command the engineer can hand the Barkeeper the right of
 * (docs/design/humans/commands.md says which commands each takes).
 */
export const RightKind = z.enum([
  'recipe',
  'findings',
  'questions',
  'verdict',
  'evaluation',
  'brief',
  'cancel',
  'skip',
  'plan',
  'gate',
  'retry',
  'rewind',
  'pause',
  'settings',
  'nipper',
  'group',
  'file',
  'label',
  'close',
  'send-back',
  'fix',
  'size',
  'milestone',
]);
export type RightKind = z.infer<typeof RightKind>;

// A kind as an event stores it: typed as a string, and held to the kinds above when read.
const StoredRightKind = z.string().regex(new RegExp(`^(${RightKind.options.join('|')})$`));

/**
 * The session of a brewer's attempt, so any action can resume the right session: its id, which the
 * driver chose before claude started or the agent gave later, the agent it ran as (its step's, else
 * foedrum.jsonc's, as the setup of its start has them, also when it resumes an older session, or a
 * backup of that one), and the worktree it runs in. `asked`: the agent it asked for, only when it
 * ran on a backup; `resumes`: the session it continues; `fallback`: why it started a new session
 * where its brewer would have resumed one; `workingCopyOf`: for a new session that goes on in the
 * worktree of an earlier one, the attempt of its step that made that worktree.
 */
export const SessionRef = z.strictObject({
  id: SessionId,
  agent: PathSafeId,
  asked: PathSafeId.optional(),
  resumes: SessionId.optional(),
  worktree: NonEmpty,
  fallback: NonEmpty.optional(),
  workingCopyOf: z.number().int().positive().optional(),
});
export type SessionRef = z.infer<typeof SessionRef>;

/**
 * The session as its attempt starts: an agent that picks its own id has none yet, and
 * `attempt.session` records it once the agent gave it.
 */
export const StartedSession = SessionRef.partial({ id: true });
export type StartedSession = z.infer<typeof StartedSession>;

/** The highest id of an issue's comments that an attempt's prompt told its session. */
export const HeardComments = z.strictObject({
  repo: NonEmpty,
  issue: z.number().int().positive(),
  id: z.number().int().positive(),
});
export type HeardComments = z.infer<typeof HeardComments>;

const Digest = z.string().regex(/^[0-9a-f]{64}$/, 'Must be 64 lowercase hex characters');

/**
 * The SHA-256 digests of what a brewer attempt read, never the text: its brewer file,
 * each input by name, each comment of the order by id, and each house-yeast rule by id. `maps` names
 * the base commit of each system map entry its repositories input held, so a rebuild finds the
 * entries; an attempt that read no map has none.
 */
export const AttemptReads = z.strictObject({
  brewer: Digest,
  inputs: z.array(z.strictObject({ name: NonEmpty, digest: Digest })),
  comments: z.array(HeardComments.extend({ digest: Digest })),
  rules: z.array(z.strictObject({ id: NonEmpty, digest: Digest })),
  maps: z.array(z.strictObject({ repo: NonEmpty, commit: CommitSha })).optional(),
});
export type AttemptReads = z.infer<typeof AttemptReads>;

/**
 * What the agent's program reported as its session started: its version and the model it ran, for
 * diagnosis. A run that ended before that report has none.
 */
export const ProgramReport = z.strictObject({
  version: NonEmpty,
  model: NonEmpty,
});
export type ProgramReport = z.infer<typeof ProgramReport>;

const ReportAsClaude = z.looseObject({ type: z.literal('step.finished'), claude: ProgramReport });

/**
 * A stored event as `Event` takes it. A log can hold a step.finished whose report is under `claude`,
 * so every reading of a stored event goes through this; a new event is written as `program` alone.
 */
export const fromStored = (event: unknown): unknown => {
  const old = ReportAsClaude.safeParse(event);
  if (!old.success || 'program' in old.data) return event;
  const { claude, ...rest } = old.data;
  return { ...rest, program: claude };
};

/** The model family a limit holds for; left out, it holds for every model. */
const limitHolds = { models: z.string().optional() };

/** A limit or balance that refuses every request of an agent until it resets or a person acts. */
export const OutOfTokens = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('window'),
    limit: z.string(),
    // As the agent wrote it: `3:45pm`, `Mon 12:00am`, `Oct 13 at 10am (America/Buenos_Aires)`.
    resets: z.string(),
    /** The same reset as a moment, when the agent gave one. */
    resetsAt: Timestamp.optional(),
    ...limitHolds,
  }),
  z.strictObject({ kind: z.literal('spend'), limit: z.string(), ...limitHolds }),
  z.strictObject({ kind: z.literal('credit'), ...limitHolds }),
]);
export type OutOfTokens = z.infer<typeof OutOfTokens>;

/**
 * The worktree an attempt was given: in which repository, where, on which branch and at which
 * commit, so it survives restarts and a later attempt can get it back. The path and branch say
 * where it was and nothing acts on them: `recreate` builds both from the attempt again and takes
 * only the commit.
 */
export const WorktreeRef = z.strictObject({
  repo: Repo,
  path: NonEmpty,
  branch: NonEmpty,
  commit: CommitSha,
});
export type WorktreeRef = z.infer<typeof WorktreeRef>;

/**
 * A checkout a read-only attempt of a Brewery order was given, one per repository of the Brewery:
 * which repository, where, and the commit it was at, so a resumed session gets the same
 * folder back. The path says where it was; the checkout is made again from the attempt and the
 * commit.
 */
export const CheckoutRef = z.strictObject({
  repo: Repo,
  path: NonEmpty,
  commit: CommitSha,
});
export type CheckoutRef = z.infer<typeof CheckoutRef>;

/**
 * The issue of an order or sub-order: an issue in the Brewery, or a claimed issue of the target
 * repository `repo`, whose order is a Brewery issue.
 */
export const OrderRef = z.strictObject({ issue: IssueNumber, repo: Repo.optional() });
export type OrderRef = z.infer<typeof OrderRef>;

/**
 * The route back that scheduled an attempt: `failed` from a check step's `onFail`, with the
 * conflict of its base merge at `tip` as its cause when that merge conflicted; `findings` from a
 * brewer's `onBlocked`, with `needsBase` when it asked for the base, and on a round for Brett's
 * survivors with the Taster `beside` whose findings wait for it to end; `panel` from a panel's
 * `onSendBack`, when its answer sends points back; `pull_request` from the
 * openPullRequest step's `onPullRequestFail`: its
 * pull request failed its checks on `head`, or, by `cause`, on its tree merged with the base at
 * `tip`, conflicts with the base at `tip`, or got changes asked for in `reviews` of someone in the
 * Brewery's `users`.
 */
export const ScheduleRoute = z.discriminatedUnion('why', [
  z.strictObject({
    from: StepId,
    why: z.literal('failed'),
    cause: z.strictObject({ kind: z.literal('conflict'), tip: CommitSha }).optional(),
  }),
  z.strictObject({
    from: StepId,
    why: z.literal('findings'),
    needsBase: z.literal(true).optional(),
    beside: StepId.optional(),
  }),
  z.strictObject({ from: StepId, why: z.literal('panel') }),
  z
    .strictObject({
      from: StepId,
      why: z.literal('pull_request'),
      pullRequest: PullRequestUrl,
      head: CommitSha,
      cause: z.enum(['merged_check', 'conflict', 'review']).optional(),
      tip: CommitSha.optional(),
      reviews: z.array(ReviewId).min(1).max(MOST_REVIEWS).optional(),
    })
    .refine(
      (route) =>
        (route.cause === 'merged_check' || route.cause === 'conflict') ===
        (route.tip !== undefined),
      { message: 'A route with a merged_check or conflict cause names its tip, and only it does' },
    )
    .refine((route) => (route.cause === 'review') === (route.reviews !== undefined), {
      message: 'A route with a review cause names its reviews, and only it does',
    }),
]);
export type ScheduleRoute = z.infer<typeof ScheduleRoute>;

/** A sub-order's name in its plan: dependencies and the graph name it, since no issue exists yet. */
export const PlanId = z
  .string()
  .regex(
    /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/,
    'Must be 1 to 40 lower-case letters, digits or "-", starting and ending with a letter or digit',
  );

/** The most paths one sub-order touches: a plan limit, as `MOST_SUB_ORDERS` is. */
export const MOST_TOUCHES = 20;

/**
 * A sub-order writes in exactly one repository. `touches`: the paths its plan says it changes, at
 * most as many as a plan lists (`MOST_TOUCHES`).
 */
export const SubOrderRef = z.strictObject({
  issue: IssueNumber,
  repo: Repo,
  touches: z.array(RelativePath).min(1).max(MOST_TOUCHES).optional(),
  // The id of the plan entry it was opened from.
  entry: PlanId.optional(),
});

/** Where a sub-order's batch came from: the approved plan's batch, step and attempt, and its entry. */
export const PlanOrigin = z.strictObject({
  batchId: BatchId,
  stepId: StepId,
  attempt: Attempt,
  entry: PlanId,
});
export type PlanOrigin = z.infer<typeof PlanOrigin>;

/**
 * The pull request a batch claimed (`foedrum pr`): the head a person approved, the branch it
 * merges into and the login that opened it, as they were when it was claimed. Its title and body
 * are never recorded: they are untrusted text.
 */
export const PullRequestOrigin = z.strictObject({
  head: CommitSha,
  base: NonEmpty,
  author: NonEmpty,
});
export type PullRequestOrigin = z.infer<typeof PullRequestOrigin>;
export type SubOrderRef = z.infer<typeof SubOrderRef>;

/**
 * `subOrder` waits for `blockedBy`'s code once it merged (`code`), for its release (`release`), or
 * is done on its open pull request's branch (`branch`, a person's entry only).
 */
export const Dependency = z.strictObject({
  subOrder: IssueNumber,
  blockedBy: IssueNumber,
  kind: z.enum(['code', 'release', 'branch']),
});
export type Dependency = z.infer<typeof Dependency>;

export const Usage = z.strictObject({
  inputTokens: Count,
  outputTokens: Count,
  cacheReadTokens: Count,
  cacheWriteTokens: Count,
});
export type Usage = z.infer<typeof Usage>;

/** The most command prefixes a receipt keeps of one tool family, denied or erred. */
export const MOST_REFUSED = 5;
/** A shell command's first one or two words: never its arguments, which are model output. */
const RefusedPrefix = z
  .string()
  .regex(/^[A-Za-z0-9._-]{1,32}( [A-Za-z0-9._-]{1,32})?$/, 'Must be one or two plain words');

/** claude's list price, which some recorded events hold: read, so they still parse, and dropped. */
const RecordedCost = z
  .number()
  .nonnegative()
  .optional()
  .describe("Claude's list price, which older events hold, and which nothing reads");

/** What an attempt took, from its stream, never its cost; its tokens are on `usage`. */
export const Receipt = z
  .strictObject({
    /** Whether claude's `result` event was read. */
    complete: z.boolean(),
    durationMs: Count.optional(),
    apiDurationMs: Count.optional(),
    turns: Count,
    /**
     * The run resumed its session: its API duration and tokens per model are then the session's
     * so far, not the run's alone.
     */
    resumed: z.literal(true).optional(),
    costUsd: RecordedCost,
    models: z
      .array(
        z
          .strictObject({ model: NonEmpty, ...Usage.shape, costUsd: RecordedCost })
          .transform(({ costUsd: _, ...used }) => used),
      )
      .min(1)
      .optional(),
    /** File tool calls that came back without an error. */
    edits: Count,
    /** Per tool family, in the order each first erred; denied calls are not errors. */
    toolErrors: z.array(
      z.strictObject({
        tool: NonEmpty,
        count: z.int().positive(),
        prefixes: z.array(RefusedPrefix).max(MOST_REFUSED),
      }),
    ),
    /** Per tool family, in the order each was first denied. */
    denied: z.array(
      z.strictObject({
        tool: NonEmpty,
        count: z.int().positive(),
        refused: z.array(RefusedPrefix).max(MOST_REFUSED),
      }),
    ),
  })
  .transform(({ costUsd: _, ...receipt }) => receipt);
export type Receipt = z.infer<typeof Receipt>;

/** The most files changed, files read, commands and messages a run's record keeps. */
export const MOST_RECORDED_FILES = 80;
export const MOST_RECORDED_COMMANDS = 40;
export const MOST_RECORDED_MESSAGES = 5;

const RecordedPaths = z.array(NonEmpty).max(MOST_RECORDED_FILES);

/**
 * What a brewer's run did, the latest of each, for a new session that takes over its worktree:
 * model output, each text on one line and read for a secret. A command with no `ended` had no
 * answer when the run ended.
 */
export const RunRecord = z.strictObject({
  changed: RecordedPaths,
  read: RecordedPaths,
  commands: z
    .array(
      z.strictObject({ command: NonEmpty, ended: z.enum(['succeeded', 'failed']).exactOptional() }),
    )
    .max(MOST_RECORDED_COMMANDS),
  messages: z.array(NonEmpty).max(MOST_RECORDED_MESSAGES),
});
export type RunRecord = z.infer<typeof RunRecord>;

const Tail = z.string().max(MAX_TAIL_LENGTH);
// `check` is left out for a Brewery's literal command or the repository's setup, which `setup`
// says; `changed`: the test check ran the repository's testChanged; `lockfile`: the file a refresh
// after a release bump wrote; `command`: the line as it ran; `unsandboxed`: a check or a setup on
// native Windows, where no sandbox held it.
const ran = {
  check: CheckName.optional(),
  setup: z.literal(true).optional(),
  changed: z.literal(true).optional(),
  lockfile: NonEmpty.optional(),
  command: NonEmpty,
  unsandboxed: z.literal(true).optional(),
  // How long its run took, the engine's own work in the step.
  durationMs: Count,
};

/** What one check of a check step did. */
export const GravityReading = z.discriminatedUnion('result', [
  // The repository has no such check (null in foedrum.jsonc): skipped, never guessed.
  z.strictObject({ result: z.literal('skipped'), check: CheckName }),
  z.strictObject({
    result: z.literal('exited'),
    ...ran,
    exitCode: z.int(),
    tail: Tail,
    // The failing tests its test reports named, read through the test map: a command that writes
    // its reports to files may print nothing to its tail.
    failing: z
      .strictObject({
        tests: z.array(NonEmpty.max(MAX_TEST_NAME_LENGTH)).min(1).max(MOST_FAILING_TESTS),
        more: Count,
      })
      .optional(),
    // The first error line a started app printed, which fails the run of a start that exited 0.
    errorLine: NonEmpty.max(MAX_TEST_NAME_LENGTH).optional(),
  }),
  // The process runner killed its tree: the step's deadline, a stop, or too much output.
  z.strictObject({
    result: z.literal('killed'),
    ...ran,
    killed: z.enum(['timed-out', 'stopped', 'too-much-output']),
    tail: Tail,
  }),
  // A signal the runner did not send ended it: a crash, an abort, the OOM killer.
  z.strictObject({ result: z.literal('signaled'), ...ran, signal: NonEmpty, tail: Tail }),
  // It could not start; the tail says why.
  z.strictObject({ result: z.literal('unstarted'), ...ran, tail: Tail }),
]);
export type GravityReading = z.infer<typeof GravityReading>;

/** The longest reason a base check records for checks that did not run. */
export const MAX_UNCHECKED_LENGTH = 500;

export const Answer = z.strictObject({ q: NonEmpty, answer: NonEmpty });
export type Answer = z.infer<typeof Answer>;

/** The most stale paths `step.finished` keeps of a stale test map. */
export const MOST_STALE_PATHS = 10;

/**
 * A test map a check step found stale and did not fail for: its repository, where it is kept, the
 * first stale paths (a manifest added or removed, a report outside the map, a module's missing
 * report), and how many more there were.
 */
export const StaleMap = z.strictObject({
  repo: NonEmpty,
  kept: z.enum(['repo', 'brewery']),
  paths: z.array(NonEmpty.max(1_000)).min(1).max(MOST_STALE_PATHS),
  more: Count,
});
export type StaleMap = z.infer<typeof StaleMap>;

/** The most open findings a Stuck reason keeps of a findings route that ran out. */
export const MOST_OPEN_FINDINGS = 10;
/** An open finding's number in its stop's list, counted from 1. */
const FindingNumber = z.int().positive();
/** The most of a kept finding's file or `why`: what the status comment reads of it. */
export const MAX_OPEN_FINDING_TEXT = 1_000;

/** An open finding of the last round, its texts cut to `MAX_OPEN_FINDING_TEXT`. */
export const OpenFinding = KeptFinding.extend({
  file: KeptFinding.shape.file.unwrap().max(MAX_OPEN_FINDING_TEXT).optional(),
  why: NonEmpty.max(MAX_OPEN_FINDING_TEXT),
});
export type OpenFinding = z.infer<typeof OpenFinding>;

/**
 * A findings route that used its rounds: how many it used, the first open findings of
 * its last round, and how many more there were.
 */
export const RoundsOut = z.strictObject({
  rounds: Count,
  open: z.array(OpenFinding).max(MOST_OPEN_FINDINGS),
  more: Count,
});
export type RoundsOut = z.infer<typeof RoundsOut>;

/** The most findings `step.finished` keeps of an attempt blocked by findings: one per disposition. */
export const MOST_RECORDED_FINDINGS = MOST_DISPOSITIONS;

/** The most files or modules of each kind a check step's coverage listing keeps. */
export const MOST_LISTED = 10;

/** Some of a kind of file the uncovered-line check did not judge: the first, and how many more. */
const ListedFiles = z.strictObject({
  files: z.array(NonEmpty.max(MAX_OPEN_FINDING_TEXT)).min(1).max(MOST_LISTED),
  more: Count,
});

/**
 * What a check step's uncovered-line check did not measure, for the status comment: changed code
 * files no LCOV report loaded, changed files outside every code and test area, and the modules
 * with `coverage: none` whose code the change touched.
 */
export const CoverageListing = z.strictObject({
  notLoaded: ListedFiles.optional(),
  /** Changed code files no Cobertura report lists, so with no executable lines. */
  noLines: ListedFiles.optional(),
  outside: ListedFiles.optional(),
  unmeasured: z.array(NonEmpty.max(MAX_OPEN_FINDING_TEXT)).min(1).max(MOST_LISTED).optional(),
});
export type CoverageListing = z.infer<typeof CoverageListing>;

/**
 * The tests a Gauger named that a test run's reports hold under no name: the first, each kept as a
 * failing test's name is, and how many more. None when the run's reports hold them all,
 * so a later run can take a line off; a run whose reports were not read records nothing.
 */
export const UnreportedTests = z.strictObject({
  tests: z.array(NonEmpty.max(MAX_TEST_NAME_LENGTH)).max(MOST_FAILING_TESTS),
  more: Count,
});
export type UnreportedTests = z.infer<typeof UnreportedTests>;

/**
 * The most mutants an attempt records: the verdicts it kept from the rounds before it, up to twenty
 * rounds of Brett's proposals, and its own.
 */
export const MOST_RECORDED_MUTANTS = 20 * MOST_MUTANTS;

/** The most of a recorded mutant's file, description, reason or why. */
export const MAX_MUTANT_TEXT = 500;

const MutantText = NonEmpty.max(MAX_MUTANT_TEXT);

/**
 * What the engine found of one of Brett's mutants: killed by the first test the mutant makes fail
 * (it fails more often or passes less often than at the baseline, or no longer reports), survived,
 * timed out (killed), invalid by the mutant check's reason, not judged, with why, as a mutant that
 * broke the build is, or not covered: no test Brett named and no test file of the batch could catch
 * it, so it never ran.
 */
export const MutantVerdict = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('killed'), by: NonEmpty.max(MAX_TEST_NAME_LENGTH) }),
  z.strictObject({ kind: z.literal('survived') }),
  z.strictObject({ kind: z.literal('timedOut') }),
  z.strictObject({ kind: z.literal('invalid'), reason: MutantText }),
  z.strictObject({ kind: z.literal('notJudged'), why: MutantText }),
  z.strictObject({ kind: z.literal('notCovered') }),
]);
export type MutantVerdict = z.infer<typeof MutantVerdict>;

/** One mutant of a Brett attempt as `step.finished` keeps it: where, what, and its verdict. */
export const MutantRecord = z.strictObject({
  file: MutantText,
  line: z.int().positive(),
  description: MutantText,
  // The edit of a survivor, of a mutant left unjudged or of one a round dismissed as equivalent,
  // the line it replaced and the line that replaced it (empty to delete it), so the reports can
  // show it; optional, so a record without them still reads.
  original: z.string().max(MAX_MUTANT_TEXT).optional(),
  replacement: z.string().max(MAX_MUTANT_TEXT).optional(),
  verdict: MutantVerdict,
  // A verdict a later round kept: the round, as the attempt number of the Brett step,
  // that decided it; absent on a verdict the attempt's own round decided.
  keptFrom: z.int().positive().optional(),
  // How long its test run took, 0 for a mutant that never ran.
  durationMs: Count,
});
export type MutantRecord = z.infer<typeof MutantRecord>;

/** A recorded mutant's place, and its edit when the record holds one. */
export const MutantPlace = MutantRecord.pick({
  file: true,
  line: true,
  original: true,
  replacement: true,
});
export type MutantPlace = z.infer<typeof MutantPlace>;

/** One unmutated run of a Brett attempt: how long it took, setup included, for the engine's time. */
export const BaselineRecord = z.strictObject({ durationMs: Count });
export type BaselineRecord = z.infer<typeof BaselineRecord>;

/**
 * What the engine found of a brewer's claim that a test file catches a survivor: the
 * survivor's place, the file named, and whether it killed the mutant, by the first test that failed,
 * or left the finding open, with why.
 */
export const SurvivorAnswer = z.strictObject({
  file: MutantText,
  line: z.int().positive(),
  test: MutantText,
  verdict: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('killed'), by: NonEmpty.max(MAX_TEST_NAME_LENGTH) }),
    z.strictObject({ kind: z.literal('open'), why: MutantText }),
  ]),
});
export type SurvivorAnswer = z.infer<typeof SurvivorAnswer>;

/**
 * The findings of a routed Taster's attempt blocked by findings, or of one that approves with a
 * finding about a doc: the first of them, cut as a Stuck reason's open findings are, and how many
 * more there were; and the numbers in `kept` of
 * those that name a place the Gauger's tests guard keeps, which went back to the Gauger, absent
 * when none did; and the numbers in `kept` of those that name a file of the base's docs part, which
 * go to the recipe's docs step, absent when none did. `held` marks those that sent nothing back: a
 * later Taster judges them.
 */
export const RecordedFindings = z.strictObject({
  kept: z.array(OpenFinding).max(MOST_RECORDED_FINDINGS),
  more: Count,
  ofGauger: z.array(Count).min(1).max(MOST_RECORDED_FINDINGS).optional(),
  held: z.literal(true).optional(),
  ofDocs: z.array(Count).min(1).max(MOST_RECORDED_FINDINGS).optional(),
});
export type RecordedFindings = z.infer<typeof RecordedFindings>;

/** The pass a driver's failure on a batch was last in. */
export const FailingPass = z.enum(['supervisor', 'runs', 'drive', 'cleanup', 'effects']);
export type FailingPass = z.infer<typeof FailingPass>;
/** The first line of the failure, at most 120 characters, as a rejected run's. */
const FailingSummary = NonEmpty.max(120);

/** The most changes of an order a Stuck reason lists; the rest it counts. */
export const MOST_ORDER_CHANGES = 5;

/** The most findings of a refused push its Stuck reason keeps; it counts the rest. */
export const MOST_REFUSED_SHOWN = 10;

/** A change of a claimed order's issue after its approval; `by` absent for a deleted account. */
export const OrderChange = z.discriminatedUnion('what', [
  z.strictObject({ what: z.enum(['title', 'body']), by: NonEmpty.optional(), at: Timestamp }),
  z.strictObject({
    what: z.literal('comment'),
    comment: z.number().int().positive(),
    by: NonEmpty.optional(),
    at: Timestamp,
  }),
]);
export type OrderChange = z.infer<typeof OrderChange>;

/** The most findings of the secret scan of a claimed issue its Stuck reason lists; the rest it counts. */
export const MOST_ORDER_SECRETS = 10;

/** The most parts one record of checked parts holds. */
export const MOST_CHECKED_PARTS = 500;

/** A part of a claimed issue its brewers read: its title with its body, or one comment. */
export const OrderPart = z.discriminatedUnion('what', [
  z.strictObject({ what: z.literal('issue') }),
  z.strictObject({ what: z.literal('comment'), comment: z.number().int().positive() }),
]);
export type OrderPart = z.infer<typeof OrderPart>;

/** A part of a claimed issue that passed the secret scan as it stood at `at`, its last change. */
export const CheckedPart = z.strictObject({ part: OrderPart, at: Timestamp });
export type CheckedPart = z.infer<typeof CheckedPart>;

/**
 * What looks like a secret in a part of a claimed issue, never its text: the part as it stood at
 * `at`, its last change, who wrote it (`by` absent for a deleted account), the line and the kind.
 */
export const OrderSecret = z.strictObject({
  part: OrderPart,
  by: NonEmpty.optional(),
  at: Timestamp,
  line: z.number().int().positive(),
  kind: NonEmpty,
});
export type OrderSecret = z.infer<typeof OrderSecret>;

/** The most lines a stop shows of a cleaned part before and after Foedrum's edit, and the longest one. */
export const MOST_CLEANED_LINES = 5;
export const MAX_CLEANED_LINE = 200;
export const MAX_CLEANED_REASON = 300;
export const MAX_CLEANED_REFUSAL = 1000;

/**
 * A part of a claimed issue the sanitizer changed: who wrote it (`by` absent for a
 * deleted account), the lines it changed as they were and as they are cleaned, never more, and why.
 * `refusal` is what GitHub said when it refused the edit, and only then.
 */
export const CleanedShown = z.strictObject({
  part: OrderPart,
  by: NonEmpty.optional(),
  before: z.array(z.string().max(MAX_CLEANED_LINE)).max(MOST_CLEANED_LINES),
  after: z.array(z.string().max(MAX_CLEANED_LINE)).max(MOST_CLEANED_LINES),
  reason: NonEmpty.max(MAX_CLEANED_REASON),
  refusal: NonEmpty.max(MAX_CLEANED_REFUSAL).optional(),
});
export type CleanedShown = z.infer<typeof CleanedShown>;

/**
 * What a stop on cleaned text holds: the first parts the sanitizer changed and how many more, and
 * the parts that passed, which a `continue` records as checked: those that needed no edit, and
 * once every edit is done, the edited ones as they stand after it.
 */
export const Cleaning = z.strictObject({
  parts: z.array(CleanedShown).min(1).max(MOST_ORDER_SECRETS),
  more: Count,
  checked: z.array(CheckedPart).max(MOST_CHECKED_PARTS),
});
export type Cleaning = z.infer<typeof Cleaning>;

/** The most broken files of a repository a stop names, and problems naming none of them. */
export const MOST_BROKEN_FILES = 50;
/** The longest a stop keeps of what is wrong with one file. */
export const MAX_FILE_PROBLEM = 500;

/** The version of a file there is beside a repository's own: the Brewery's or Foedrum's default. */
const OtherVersion = z.enum(['brewery', 'default']);

/** A broken file of a repository, what is wrong with it, and the version there is in its place. */
export const BrokenFile = z.strictObject({
  path: NonEmpty,
  problem: NonEmpty.max(MAX_FILE_PROBLEM),
  instead: OtherVersion.exactOptional(),
});
export type BrokenFile = z.infer<typeof BrokenFile>;

/** A file of a repository a batch runs another version of, by the engineer's answer. */
const ReplacedFile = z.strictObject({ path: NonEmpty, instead: OtherVersion });
export type ReplacedFile = z.infer<typeof ReplacedFile>;

export const StuckReason = z.discriminatedUnion('kind', [
  // The files of `repo` at `commit` do not load, so the engineer says what its new orders do:
  // `digest` is of all its own files there, which an answer holds for; `rest` is what is wrong that
  // names none of them.
  z.strictObject({
    kind: z.literal('broken_project'),
    repo: Repo,
    commit: CommitSha,
    digest: Digest,
    files: z.array(BrokenFile).max(MOST_BROKEN_FILES),
    rest: z.array(NonEmpty.max(MAX_FILE_PROBLEM)).min(1).max(MOST_BROKEN_FILES).exactOptional(),
    more: Count,
    // When it was first asked, which its reminders keep: a reply before it answers nothing.
    askedAt: Timestamp,
  }),
  z.strictObject({
    kind: z.literal('needs_input'),
    stepId: StepId,
    questions: z.array(Question).min(1),
    // Only when the answer chooses the batch's recipe: it takes no note.
    choosesRecipe: z.literal(true).optional(),
    // Only when the answer is the verdict of a check of a bug report: close or brew.
    choosesVerdict: z.literal(true).optional(),
  }),
  z.strictObject({
    kind: z.literal('blocked'),
    stepId: StepId,
    blockerKind: BlockerKind,
    summary: NonEmpty,
    // Only when a findings route ran out of rounds.
    roundsOut: RoundsOut.optional(),
    // Only when the remote refused the push or another pull request holds the branch: a retry pushes it once more.
    pushRejected: z.literal(true).optional(),
    // Only when a findings route sent a round and no attempt committed since: the step a skip goes on to.
    skipsTo: StepId.optional(),
  }),
  z.strictObject({
    kind: z.literal('attempts_exhausted'),
    stepId: StepId,
    // Those of the round it ended in; some recorded reasons count the batch's life instead.
    attempts: Attempt,
    lastReason: NonEmpty,
  }),
  z.strictObject({ kind: z.literal('deadline_passed'), stepId: StepId, deadlineAt: Timestamp }),
  z.strictObject({ kind: z.literal('waiting_for_session'), stepId: StepId }),
  // A step of a batch whose reading failed for an hour, so its deadline may not be readable.
  z.strictObject({
    kind: z.literal('failing'),
    stepId: StepId,
    pass: FailingPass,
    summary: FailingSummary,
    since: Timestamp,
  }),
  // No line from the brewer's stream since `lastProgressAt`; the stall judges no turns,
  // so `turnsWithoutProgress` is 0 for a brewer's attempt.
  z.strictObject({
    kind: z.literal('stalled'),
    stepId: StepId,
    lastProgressAt: Timestamp,
    turnsWithoutProgress: Count,
  }),
  // An Ordered batch that nothing routed by its routing deadline.
  z.strictObject({ kind: z.literal('routing'), deadlineAt: Timestamp }),
  // The openPullRequest step `stepId`'s pull request failed its checks on `head` with its
  // onPullRequestFail rounds used: the first failed checks, and how many more; or, with `cause`,
  // the check that fails on its merged tree with `branch` at `tip`, as the status line names it;
  // or the files it conflicts in with `branch` at `tip`, as the check recorded them.
  z.strictObject({
    kind: z.literal('pull_request_failed'),
    stepId: StepId,
    pullRequest: PullRequestUrl,
    head: CommitSha,
    rounds: Count,
    failed: z.array(FailedCheck).max(MOST_FAILED_CHECKS),
    more: Count,
    cause: z
      .discriminatedUnion('kind', [
        z.strictObject({
          kind: z.literal('merged_check'),
          branch: NonEmpty,
          tip: CommitSha,
          check: NonEmpty,
        }),
        z.strictObject({
          kind: z.literal('conflict'),
          branch: NonEmpty,
          tip: CommitSha,
          files: z.array(NonEmpty).min(1).max(MAX_CONFLICTS),
        }),
        // The reviews that asked for changes, by whom, and how many more.
        z.strictObject({
          kind: z.literal('review'),
          reviews: z
            .array(z.strictObject({ id: ReviewId, by: NonEmpty, via: Surface.optional() }))
            .min(1)
            .max(MOST_REVIEWS),
          more: Count,
        }),
        // The same checks failed again on the same head after their one rerun, which the round's
        // brewer asked for by judging them not this change's; `failed` names them.
        z.strictObject({ kind: z.literal('rerun') }),
        // A round already went back for these checks on this head, and a failed one has no Actions
        // run to run again, so no round that judges them not this change's can follow.
        z.strictObject({ kind: z.literal('no_rerun') }),
        // A failed check that never ran the tests (a job cancelled, a job GitHub gave no runner)
        // never ran them on its one rerun either; `failed` names them.
        z.strictObject({ kind: z.literal('no_runner') }),
      ])
      .optional(),
  }),
  // The recipe ended with the plan attempt `attempt` of `stepId` wrote, and no pull request: the
  // plan waits for a person's review.
  z.strictObject({ kind: z.literal('plan_review'), stepId: StepId, attempt: Attempt }),
  // A claimed order's issue changed after its approval: its title, its body or a comment, the
  // first few of them and how many more, up to the latest; `stepId`'s attempt waits.
  z.strictObject({
    kind: z.literal('order_changed'),
    stepId: StepId,
    changes: z.array(OrderChange).min(1).max(MOST_ORDER_CHANGES),
    more: Count,
    upTo: Timestamp,
  }),
  // The head of the pull request a batch claimed (`foedrum pr`) is no longer the one a person
  // approved: `stepId`'s attempt waits, and only a cancel ends the stop.
  z.strictObject({
    kind: z.literal('head_moved'),
    stepId: StepId,
    approved: CommitSha,
    now: CommitSha,
  }),
  // The scan of a claimed order's issue before its brewers read it: it found what looks like a
  // secret (the first findings and how many more), or the sanitizer changed text aimed at an AI
  // agent (`cleaning`, with no finding); `stepId`'s attempt waits.
  z
    .strictObject({
      kind: z.literal('sanitize'),
      stepId: StepId,
      found: z.array(OrderSecret).max(MOST_ORDER_SECRETS),
      more: Count,
      // Only when the sanitizer changed text, never with a secret found.
      cleaning: Cleaning.optional(),
    })
    .refine(({ found, cleaning }) => found.length > 0 !== (cleaning !== undefined), {
      message: 'Must hold a secret found, or cleaned text, and not both',
      path: ['found'],
    }),
  // The issue `repo`#`issue` that the prove attempt `attempt` of `stepId` runs again changed after
  // its approval, as `order_changed` lists it.
  z.strictObject({
    kind: z.literal('proof_changed'),
    stepId: StepId,
    attempt: Attempt,
    repo: Repo,
    issue: IssueNumber,
    changes: z.array(OrderChange).min(1).max(MOST_ORDER_CHANGES),
    more: Count,
    upTo: Timestamp,
  }),
  // The secret scan refused the push of `commit` at the openPullRequest step `stepId`: the first
  // findings, each with its line where it has one, and how many more the ledger keeps.
  z.strictObject({
    kind: z.literal('push_refused'),
    stepId: StepId,
    commit: CommitSha,
    findings: z.array(ScanFinding).min(1).max(MOST_REFUSED_SHOWN),
    more: Count,
  }),
  // A claimed pull request's guest tasting ended at `stepId`: its brief waits for a person to say
  // whether it is posted on the pull request.
  z.strictObject({
    kind: z.literal('guest_brief'),
    stepId: StepId,
  }),
  // A person stopped the batch's order: `stepId` is the step a retry schedules again.
  z.strictObject({
    kind: z.literal('stopped'),
    stepId: StepId,
    by: NonEmpty,
    via: Surface,
    why: NonEmpty.optional(),
  }),
]);
export type StuckReason = z.infer<typeof StuckReason>;

/** The commands that can get a Stuck batch moving again. */
export const StuckOption = z.enum([
  'answer',
  'approve',
  'lauter',
  'retry',
  'skip',
  'recipe',
  'rewind',
  'cancel',
]);
export type StuckOption = z.infer<typeof StuckOption>;

/** What a Conditioning batch waits for: a merge, a release or a sibling batch. */
export const WaitCondition = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('merge'), pullRequest: PullRequestUrl }),
  z.strictObject({
    kind: z.literal('release'),
    repo: Repo,
    package: NonEmpty,
    minVersion: NonEmpty,
  }),
  z.strictObject({ kind: z.literal('sibling'), batchId: BatchId }),
]);
export type WaitCondition = z.infer<typeof WaitCondition>;

const step = { batchId: BatchId, stepId: StepId, attempt: Attempt };

/** The most sub-orders and dependencies `order.decomposed` holds, and so a plan. */
export const MOST_SUB_ORDERS = 100;
export const MOST_PLAN_DEPENDENCIES = 1_000;

const orderDecomposed = z
  .strictObject({
    type: z.literal('order.decomposed'),
    batchId: BatchId,
    // Limits for a model-written breakdown; they also bound the cost of the checks below.
    subOrders: z.array(SubOrderRef).min(1).max(MOST_SUB_ORDERS),
    dependencies: z.array(Dependency).max(MOST_PLAN_DEPENDENCIES),
    // The approved plan it applies, by its step and attempt; absent on a breakdown with none.
    plan: z.strictObject({ stepId: StepId, attempt: Attempt }).optional(),
  })
  .superRefine(({ subOrders, dependencies }, ctx) => {
    const issues = new Set(subOrders.map((subOrder) => subOrder.issue));
    if (issues.size !== subOrders.length) {
      ctx.addIssue({ code: 'custom', message: 'Sub-orders must be unique', path: ['subOrders'] });
    }
    dependencies.forEach(({ subOrder, blockedBy }, i) => {
      if (!issues.has(subOrder) || !issues.has(blockedBy)) {
        ctx.addIssue({
          code: 'custom',
          message: 'Must name sub-orders of this breakdown',
          path: ['dependencies', i],
        });
      }
    });
    if (hasCycle(dependencies)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Must not form a cycle: those sub-orders would wait for each other forever',
        path: ['dependencies'],
      });
    }
  });

/**
 * Where a person put an order in the intake's queue: marked to finish first, or at
 * `position`, kept as the `arrival` of the order that was there, which the queue sorts by, and a
 * `tie` that orders it among the ranked orders of that arrival, the lower ahead.
 */
export const RankPlace = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('first') }),
  z.strictObject({
    kind: z.literal('position'),
    position: z.int().positive(),
    arrival: Timestamp,
    tie: z.number(),
  }),
]);
export type RankPlace = z.infer<typeof RankPlace>;

// A person moved an order of the intake's queue, or marked it to finish first; a later rank of the
// same order replaces it.
const orderRanked = z.strictObject({
  type: z.literal('order.ranked'),
  order: OrderRef,
  place: RankPlace,
  by: NonEmpty,
  via: Surface,
  why: NonEmpty.optional(),
});

/**
 * Whether `dependencies` wait for each other in a cycle: it removes the ones that wait for nothing
 * still pending until none are left; whatever remains waits in a cycle. A plan's checks reuse it.
 */
export function hasCycle<K>(
  dependencies: readonly { readonly subOrder: K; readonly blockedBy: K }[],
): boolean {
  let pending = dependencies;
  for (;;) {
    const waiting = new Set(pending.map((dependency) => dependency.subOrder));
    const next = pending.filter((dependency) => waiting.has(dependency.blockedBy));
    if (next.length === 0) return false;
    if (next.length === pending.length) return true;
    pending = next;
  }
}

/** Whose file a recipe is: the repository's own, the Brewery's, or Foedrum's. */
const Origin = z.enum(['project', 'brewery', 'default']);
export type Origin = z.infer<typeof Origin>;

/** A recipe, brewer or lens file as an attempt read it when it started. */
const RecordedFile = z.strictObject({
  origin: Origin,
  // Its name without its origin: a recipe's, a brewer's, or a lens's `diff/<name>`.
  name: NonEmpty,
  // Its path from the root of its repository, a default's under `defaults/`.
  path: NonEmpty,
  // The git blob id of the text read.
  version: z.string().regex(/^[0-9a-f]{40}$/),
  // A commit that holds that text, when there is one.
  commit: CommitSha.exactOptional(),
  // `owner/name` of the GitHub repository that has `commit`, when one does.
  repo: Repo.exactOptional(),
});
export type RecordedFile = z.infer<typeof RecordedFile>;

/** The files of a brewer's step. */
const StepFiles = z.strictObject({
  recipe: RecordedFile,
  brewer: RecordedFile,
  lenses: z.array(RecordedFile),
});
export type StepFiles = z.infer<typeof StepFiles>;

// A human's choice records who issued it and from where; a label's or the router's has neither.
const chosen = {
  type: z.literal('batch.recipe_chosen'),
  batchId: BatchId,
  recipe: NonEmpty,
  // What kind of work the recipe did when it was chosen, so a later change of its file does not
  // change what its attempts were; absent on events recorded without it.
  recipeType: RecipeType.optional(),
  reason: NonEmpty,
  // The commit of the base of the batch's repository that its change starts at (docs/design/engine/
  // invariants.md); absent on an order with no single repository.
  base: CommitSha.optional(),
  // Whether the repository's own files counted for the batch, which then reads them at `base` for
  // as long as it runs; absent on an order with no single repository.
  projectFiles: z.boolean().optional(),
  // Whose file the recipe was when it was chosen.
  origin: Origin.optional(),
  // The broken files of the repository the batch runs other versions of, and from where the
  // engineer's answer came.
  replaced: z.strictObject({ files: z.array(ReplacedFile).min(1), via: Surface }).exactOptional(),
};
const recipeChosen = z.discriminatedUnion('source', [
  z.strictObject({ ...chosen, source: z.enum(['label', 'router']) }),
  z.strictObject({
    ...chosen,
    source: z.literal('human'),
    by: NonEmpty,
    via: Surface,
    // The step whose question the answer chose it by.
    askedBy: StepId.optional(),
    // The recipe that question recommended, so the batch tells whether the answer agreed
    // with it; absent on a choice no question asked, which `foedrum recipe` makes.
    suggested: NonEmpty.optional(),
  }),
]);

export const Event = z.discriminatedUnion('type', [
  z
    .strictObject({
      type: z.literal('batch.ordered'),
      batchId: BatchId,
      order: OrderRef,
      parentBatchId: BatchId.optional(),
      // A sub-order's plan entry, when the intake ordered it from an applied plan.
      plan: PlanOrigin.optional(),
      // An Ordered batch waits to be routed, never silently: this is its deadline.
      routeBy: Timestamp,
      // When the engine ordered it; absent on orders recorded without it.
      at: Timestamp.optional(),
      // The claimed target issue's title when the intake claimed it, which its Brewery issue copies
      // when it opens; absent on a hand order and on a Brewery issue's.
      title: NonEmpty.optional(),
      // Who ordered it by hand, and from where (`foedrum order`); absent for the intake's orders and
      // sub-orders.
      by: NonEmpty.optional(),
      via: Surface.optional(),
      // The pull request claimed with `foedrum pr` or, for a proven Dependabot bump, by serve, as it
      // stood then: a person's order names `by`, serve's does not; absent on every other order.
      claimedPullRequest: PullRequestOrigin.optional(),
    })
    .refine(
      ({ by, via }) => (by === undefined) === (via === undefined),
      'Must name both who ordered it (by) and from where (via), or neither',
    ),
  recipeChosen,
  // `route`: the onFail or onBlocked route that scheduled the attempt, which counts its rounds.
  // `retry`: it runs because the attempt before it failed, so a brewer that resumes continues
  // that attempt's session. `answered`: it runs because a human answered the questions of the
  // attempt before it, so a brewer that resumes continues that session with the answers.
  // `rewound`: a resume scheduled it in place of an attempt in the round a rewind or a person's fix
  // answer scheduled, so it is in that round and its brewer gets its note.
  z.strictObject({
    type: z.literal('step.scheduled'),
    ...step,
    deadlineAt: Timestamp,
    route: ScheduleRoute.optional(),
    retry: z.literal(true).optional(),
    answered: z.literal(true).optional(),
    rewound: z.literal(true).optional(),
  }),
  // The batch reached the step and did not run it: `when` is what was not so, such as its
  // recipe's false `when`, and `note` the line the status comment says of it. `stands`: the step
  // ran before, and what it left then stands, so the batch passes over it in this round alone.
  z.strictObject({
    type: z.literal('step.skipped'),
    batchId: BatchId,
    stepId: StepId,
    when: NonEmpty,
    note: NonEmpty.optional(),
    stands: z.literal(true).optional(),
  }),
  // `session` is required for brewer steps; the schema cannot tell the step kind.
  // `worktree` is the one this attempt was given; one whose session resumes or took over an
  // earlier attempt's worktree runs in that, named by `session.worktree`, and has none.
  // `checkouts`, in place of a worktree, are a Brewery order's read-only attempt's, one per
  // repository, in the folder `session.worktree` names. `bases` are the commits the recipes of the
  // other repositories are listed at, for an attempt in one repository's worktree.
  z.strictObject({
    type: z.literal('step.started'),
    ...step,
    // When the engine started the attempt, by the driver's clock.
    at: Timestamp,
    session: StartedSession.optional(),
    worktree: WorktreeRef.optional(),
    checkouts: z.array(CheckoutRef).min(2).optional(),
    bases: z
      .array(z.strictObject({ repo: Repo, commit: CommitSha }))
      .min(1)
      .optional(),
    // An interactive step's: when its session opened, a person's wait.
    interactiveSince: Timestamp.optional(),
    // A brewer's: the files its session reads, as they were when it was opened.
    files: StepFiles.exactOptional(),
  }),
  // `readings`: a check step's, one per check it read, in order, or a brewer's, its repository's
  // setup's. `program`: a brewer's, once its agent's session started.
  z.strictObject({
    type: z.literal('step.finished'),
    ...step,
    // When the engine decided the attempt ended, by its clock.
    at: Timestamp,
    outcome: StepOutcome,
    // The tip of the branch a brewer's attempt that succeeded or ended blocked on findings
    // committed on, where the commits of its step end once the cleanup has removed the branch.
    tip: CommitSha.optional(),
    usage: Usage.optional(),
    readings: z.array(GravityReading).min(1).optional(),
    program: ProgramReport.optional(),
    // A brewer's: the limit that refused its run, or that its provider refused its login key.
    outOfTokens: OutOfTokens.optional(),
    refusedKey: z.literal(true).optional(),
    // What a brewer's attempt took, once its stream was read.
    receipt: Receipt.optional(),
    // What a brewer's attempt that did not succeed did, for a session that takes over its worktree.
    runRecord: RunRecord.optional(),
    // The house-yeast rules a brewer's plan selected for it.
    houseYeast: HouseYeastSelection.optional(),
    // The highest comment id of each issue that its prompt told it.
    commentsHeard: z.array(HeardComments).min(1).optional(),
    // What the brewer's out doc handed over: proposals a person reads, in no later prompt.
    handover: z.array(NonEmpty).max(MOST_HANDOVER_LINES).optional(),
    // The capabilities its out doc reported missing, which the leftovers issue lists after the merge.
    missing: z.array(MissingCapability).max(MOST_MISSING).optional(),
    // Its runner read an out doc, which the state branch keeps: a failed attempt's line links it.
    outDoc: z.literal(true).optional(),
    // Stopped when its batch's pause reached its stopAt: it counts against no retry.
    paused: z.literal(true).optional(),
    // The cancelled end of an attempt a person's stop abandoned, recorded while its batch stays
    // Stuck: it counts against no retry, and a retry resumes its session.
    stopped: z.literal(true).optional(),
    // A limit or a refused key with a backup to go on with: it counts against no retry.
    movedOn: z.literal(true).optional(),
    // No agent of its backup chain could serve, so it never ran.
    unserved: z.literal(true).optional(),
    // A survivor round the red proof refused for killing none, which the batch went on past.
    wentOn: z.literal(true).optional(),
    // A blocking Brett attempt whose send-backs were used up: the batch recorded its survivors and
    // went on past it.
    survivorsNoted: z.literal(true).optional(),
    // A blocking Brett attempt whose survivors' round went past a step skipped with test-first off:
    // no red proof runs them, so the step's next attempt does.
    survivorsSentPast: z.literal(true).optional(),
    // A routed Taster's findings, whatever its verdict.
    findings: RecordedFindings.optional(),
    // A check step's: the test map it found stale without failing for it.
    staleMap: StaleMap.optional(),
    // What a check step's uncovered-line check did not measure.
    coverage: CoverageListing.optional(),
    // A check step's: the tests the Gauger named that its run's reports hold under no name.
    unreported: UnreportedTests.optional(),
    // A Brett attempt's mutants, each with what the engine's runs found, and the verdicts an
    // earlier round's it kept.
    mutants: z.array(MutantRecord).min(1).max(MOST_RECORDED_MUTANTS).optional(),
    // The mutants of the round before whose verdict a Brett attempt dropped, their line rewritten
    // or deleted, at the place that round had them: no code of theirs is left to test.
    droppedMutants: z.array(MutantPlace).min(1).max(MOST_RECORDED_MUTANTS).optional(),
    // A red proof's: the survivors no test killed in a round its own red test proved, which are
    // filed as those of a round that killed none are.
    survivorsLeft: z.array(MutantRecord).min(1).max(MOST_RECORDED_MUTANTS).optional(),
    // The claims of a brewer's out doc that a test file catches a survivor, with what the engine found.
    survivorAnswers: z.array(SurvivorAnswer).min(1).max(MOST_DISPOSITIONS).optional(),
    // Its unmutated runs, one per set of test files a round ran, in the order they ran.
    baselines: z.array(BaselineRecord).min(1).max(MOST_MUTANTS).optional(),
  }),
  z.strictObject({
    type: z.literal('input.received'),
    batchId: BatchId,
    stepId: StepId,
    by: NonEmpty,
    via: Surface,
    answers: z.array(Answer).min(1),
  }),
  z.strictObject({
    type: z.literal('batch.stuck'),
    batchId: BatchId,
    reason: StuckReason,
    options: z
      .array(StuckOption)
      .min(1)
      .refine((options) => new Set(options).size === options.length, 'Must be unique'),
    // A Stuck batch waits for a human, never silently: the reminder is its deadline.
    remindAt: Timestamp,
    // When decide made it Stuck or reminded of it, by its clock: an attempt it stopped ends there.
    at: Timestamp,
  }),
  z
    .strictObject({
      type: z.literal('batch.resumed'),
      batchId: BatchId,
      by: NonEmpty,
      via: Surface,
      action: z.enum(['retry', 'skip', 'recipe', 'answer', 'lauter']),
      // A retry of a batch Stuck on routing, and a resume of one that asked about broken files,
      // sends it back to Ordered with this deadline.
      routeBy: Timestamp.optional(),
      // The answer picked another version of each broken file the stop named.
      replaced: z.literal(true).exactOptional(),
      // The comment on the Brewery issue whose reply this was: that reply answers nothing again.
      reply: z.int().positive().exactOptional(),
      // When the Barkeeper resumed it, so the engineer can set it beside the rights; only on its
      // commands.
      at: Timestamp.exactOptional(),
      // An answer to the open findings of a findings stop: their numbers in the stop's list, each
      // in exactly one of the two. Only an answer has them. `gauger`: the numbers among `fix` about a
      // test file the batch's Gauger committed, which go to its round first while the other `fix`
      // numbers wait for the code round after it; only an answer that needs both rounds has it.
      findings: z
        .strictObject({
          fix: z.array(FindingNumber).max(MOST_OPEN_FINDINGS),
          ignore: z.array(FindingNumber).max(MOST_OPEN_FINDINGS),
          gauger: z.array(FindingNumber).max(MOST_OPEN_FINDINGS).optional(),
          // The fix numbers a person gave each word, which says where the fix goes.
          words: z
            .strictObject({
              context: z.array(FindingNumber).max(MOST_OPEN_FINDINGS).optional(),
              call: z.array(FindingNumber).max(MOST_OPEN_FINDINGS).optional(),
              engine: z.array(FindingNumber).max(MOST_OPEN_FINDINGS).optional(),
            })
            .optional(),
        })
        .optional(),
      // An answer to a list of proposals: their numbers in the list, none for `none`.
      accepted: z.array(FindingNumber).max(MOST_PROPOSALS).optional(),
      // An answer that closed the bug report a check said does not stand: the verdict and
      // the evidence of the question it answered.
      closed: z
        .strictObject({ verdict: InfectionVerdict, evidence: z.array(NonEmpty).min(1) })
        .optional(),
      // What the person added to an answer: for the fix round, the session that asked, or the step
      // after a choice of proposals.
      note: NonEmpty.optional(),
    })
    .superRefine(({ action, findings, accepted, closed, note }, ctx) => {
      const only = (path: string, message: string) =>
        ctx.addIssue({ code: 'custom', message, path: [path] });
      if (action !== 'answer' && findings !== undefined)
        only('findings', 'Only an answer takes findings');
      if (action !== 'answer' && accepted !== undefined)
        only('accepted', 'Only an answer takes accepted');
      if (action !== 'answer' && closed !== undefined)
        only('closed', 'Only an answer takes closed');
      if (action !== 'answer' && note !== undefined) only('note', 'Only an answer takes a note');
      if (findings?.fix.some((number) => findings.ignore.includes(number))) {
        only('findings', 'Must put each finding in one list, fix or ignore');
      }
      if (findings?.gauger?.some((number) => !findings.fix.includes(number))) {
        only('findings', 'Must take the Gauger’s findings from the fix list');
      }
      const worded = Object.values(findings?.words ?? {})
        .filter(Array.isArray)
        .flat();
      if (
        worded.some((number, at) => !findings?.fix.includes(number) || worded.indexOf(number) < at)
      ) {
        only('findings', 'Must give a word only to a fix finding, once');
      }
    }),
  // A person signed off the plan attempt `attempt` of `stepId` wrote, the batch Stuck for its
  // review; `plan`: the digest of that attempt's recorded out doc; `blockedBy`: the issues its
  // sub-orders wait for, absent for none.
  z.strictObject({
    type: z.literal('batch.approved'),
    batchId: BatchId,
    stepId: StepId,
    attempt: Attempt,
    plan: z.string().regex(/^[0-9a-f]{16}$/),
    by: NonEmpty,
    via: Surface,
    at: Timestamp,
    blockedBy: z.array(PlanBlocker).min(1).max(MOST_BLOCKERS).optional(),
  }),
  orderDecomposed,
  orderRanked,
  z.strictObject({
    type: z.literal('batch.waiting'),
    batchId: BatchId,
    on: WaitCondition,
    remindAt: Timestamp,
  }),
  z.strictObject({
    type: z.literal('bottle.opened'),
    bottleId: NonEmpty,
    repo: Repo,
    subOrders: z.array(IssueNumber).min(1),
    pullRequest: PullRequestUrl,
  }),
  z.strictObject({
    type: z.literal('release.observed'),
    repo: Repo,
    package: NonEmpty,
    /** The release's tag as the code host has it, never parsed. */
    version: NonEmpty,
    /** The release's web page, and its notes cut to `MAX_RELEASE_NOTES_LENGTH`; a bare tag has neither. */
    url: HttpsUrl.optional(),
    notes: z.string().max(MAX_RELEASE_NOTES_LENGTH).optional(),
  }),
  z.strictObject({
    type: z.literal('system.mapped'),
    repo: Repo,
    /** The base commit the manifests were read at. */
    commit: CommitSha,
    entry: SystemMapEntry,
  }),
  z.strictObject({
    type: z.literal('batch.rewound'),
    batchId: BatchId,
    toStepId: StepId,
    by: NonEmpty,
    via: Surface,
    shas: z.record(Repo, CommitSha),
    // What the person wants from the step, given to its next attempt as an input.
    note: NonEmpty.optional(),
  }),
  z.strictObject({
    type: z.literal('batch.on_tap'),
    batchId: BatchId,
    // None when the recipe ends without an openPullRequest action.
    pullRequests: z.array(PullRequestUrl),
  }),
  z.strictObject({
    type: z.literal('batch.cancelled'),
    batchId: BatchId,
    by: NonEmpty,
    via: Surface,
    // When decide recorded the cancel, by its clock: an attempt it stopped ends there.
    at: Timestamp,
    // Only of a batch that asked about broken files: the new routing deadline of the orders that
    // waited for it.
    routeBy: Timestamp.exactOptional(),
  }),
  // A person's "continue" approved the batch's claimed issue as it was up to `upTo`: a change
  // after it asks again.
  z.strictObject({
    type: z.literal('order.approved'),
    batchId: BatchId,
    upTo: Timestamp,
    by: NonEmpty,
    via: Surface,
  }),
  // The secret scan found nothing in these parts of the batch's claimed issue, each as it stood at
  // its time: they are not scanned again until they change.
  z.strictObject({
    type: z.literal('order.checked'),
    batchId: BatchId,
    parts: z.array(CheckedPart).min(1).max(MOST_CHECKED_PARTS),
  }),
  // A person judged what the scan found in these parts of the batch's claimed issue to be no secret,
  // so they count as checked as they stood.
  z.strictObject({
    type: z.literal('order.kept'),
    batchId: BatchId,
    parts: z.array(CheckedPart).min(1).max(MOST_CHECKED_PARTS),
    by: NonEmpty,
    via: Surface,
  }),
  // A person let the refused push of `commit` at the openPullRequest step `stepId` go, for that
  // exact commit and all its findings, with why.
  z.strictObject({
    type: z.literal('push.allowed'),
    batchId: BatchId,
    stepId: StepId,
    commit: CommitSha,
    why: NonEmpty,
    by: NonEmpty,
    via: Surface,
  }),
  // A driver's passes have failed on the batch for an hour, since `since`; it changes no lane.
  z.strictObject({
    type: z.literal('batch.failing'),
    batchId: BatchId,
    pass: FailingPass,
    summary: FailingSummary,
    since: Timestamp,
  }),
  // A tick's passes went over the batch that carried the mark clean.
  z.strictObject({ type: z.literal('batch.recovered'), batchId: BatchId }),
  // A person handed the batch from the driver `from` to the driver `to`. `until`: when
  // `from`'s lease would have expired, before which no driver applies an effect of the batch.
  z.strictObject({
    type: z.literal('batch.taken_over'),
    batchId: BatchId,
    by: NonEmpty,
    via: Surface,
    from: NonEmpty,
    to: NonEmpty,
    until: Timestamp,
    // The step whose session `to` resumes: `from` stops its run of that step.
    resumes: StepId.optional(),
  }),
  // A person's record that a sub-order's work merged in a pull request no batch of it opened
  // (`foedrum merged`): it counts as the sub-order's merged pull request. `batchId`: its order's
  // latest batch when it was recorded, which it belongs to and whose effects close the sub-order's
  // Brewery issue, so rack's archive forgets it with that batch.
  z.strictObject({
    type: z.literal('sub_order.merged'),
    batchId: BatchId,
    issue: IssueNumber,
    pullRequest: PullRequestUrl,
    by: NonEmpty,
    via: Surface,
    at: Timestamp,
  }),
  // A person's record that a sub-order is not built (`foedrum drop`): it no longer keeps
  // its order open, and its dependants stay held. `batchId`: its order's latest batch when it was
  // recorded, as `sub_order.merged`'s is.
  z.strictObject({
    type: z.literal('sub_order.dropped'),
    batchId: BatchId,
    issue: IssueNumber,
    reason: NonEmpty,
    by: NonEmpty,
    via: Surface,
    at: Timestamp,
  }),
  // A pull request of the batch was merged or closed, as the intake saw it, at `at`; recorded once.
  z.strictObject({
    type: z.literal('pull_request.ended'),
    batchId: BatchId,
    pullRequest: PullRequestUrl,
    state: z.enum(['merged', 'closed']),
    at: Timestamp,
  }),
  // How an open pull request of the batch merges with its base's tip, as the intake's merge-tree
  // saw it once the tip moved: the files it conflicts in, none when clean.
  z.strictObject({
    type: z.literal('pull_request.base_checked'),
    batchId: BatchId,
    pullRequest: PullRequestUrl,
    branch: NonEmpty,
    tip: CommitSha,
    // The head merged with the tip; absent on records written without it.
    head: CommitSha.optional(),
    conflicts: z.array(NonEmpty).min(1).max(MAX_CONFLICTS).optional(),
    // The bottle branch's tip when someone else pushed to it: no merge-tree ran, and none will.
    branchMoved: CommitSha.optional(),
    // On a clean merge, the first reading of the checks on the merged tree that did not pass, or
    // why they did not run.
    failed: GravityReading.optional(),
    unchecked: z.string().min(1).max(MAX_UNCHECKED_LENGTH).optional(),
  }),
  // The check of an open pull request's merged tree waits for a check slot, or holds one.
  // `deadlineAt` is its place in the queue; the record lapses there too, unless `lapsesAt` is later:
  // a wait that outlasts a record writes it again with its first `deadlineAt` and a later `lapsesAt`.
  // A run that stopped, or ended with no record of its own, records `released` to free its slot.
  z.strictObject({
    type: z.literal('pull_request.base_check_slot'),
    batchId: BatchId,
    pullRequest: PullRequestUrl,
    phase: z.enum(['waits', 'taken', 'released']),
    deadlineAt: Timestamp,
    lapsesAt: Timestamp.optional(),
  }),
  // How the head of an open pull request of the batch merges with the head of another open
  // pull request of the Brewery's in the same repository, as the intake's merge-tree saw it once
  // for that pair of heads: the files they conflict in, none when clean. Recorded for
  // each of the two batches.
  z.strictObject({
    type: z.literal('pull_request.pair_checked'),
    batchId: BatchId,
    pullRequest: PullRequestUrl,
    head: CommitSha,
    other: PullRequestUrl,
    otherHead: CommitSha,
    conflicts: z.array(NonEmpty).min(1).max(MAX_CONFLICTS).optional(),
  }),
  // A check on an open pull request's head still runs, or none is there yet, as the first pass
  // that saw it found: when it began to wait; again on a head recorded finished once
  // a check on it runs again.
  z.strictObject({
    type: z.literal('pull_request.checks_pending'),
    batchId: BatchId,
    pullRequest: PullRequestUrl,
    head: CommitSha,
    since: Timestamp,
  }),
  // Every check on an open pull request's head finished: each with its conclusion,
  // failed first, and how many more there were; again on the same head when its checks changed.
  z.strictObject({
    type: z.literal('pull_request.checks_finished'),
    batchId: BatchId,
    pullRequest: PullRequestUrl,
    head: CommitSha,
    checks: z.array(HeadCheck).max(MAX_HEAD_CHECKS),
    more: z.int().positive().optional(),
  }),
  // The reviews of an open pull request that ask for changes and have not sent the batch back, by
  // someone in the Brewery's `users`, each that person's latest review that approves, asks for
  // changes or was dismissed, oldest first, and how many more; again when they change,
  // none once they no longer ask. The notes `foedrum send-back` typed stand first among them
  // until a round took them on.
  z.strictObject({
    type: z.literal('pull_request.reviews_read'),
    batchId: BatchId,
    pullRequest: PullRequestUrl,
    reviews: z.array(AskedReview).max(MOST_REVIEWS),
    more: z.int().positive().optional(),
  }),
  // The failed checks on an open pull request's `head` are run again, once, because the brewer a
  // failing-check round brought back judged them not this change's: the checks run again are
  // recorded after this one, and the same checks failing again on this head stop the batch.
  // `never`: the names of the failed checks that never ran the tests, run again with no round
  // counted; absent for checks a round judged not this change's.
  z.strictObject({
    type: z.literal('pull_request.checks_rerun'),
    batchId: BatchId,
    pullRequest: PullRequestUrl,
    head: CommitSha,
    never: z.array(HeadCheck.shape.name).min(1).max(MAX_HEAD_CHECKS).optional(),
  }),
  // A verdict that the `head` of an open pull request is ready to merge: the name it is posted
  // under, and what was reviewed and left out. It says nothing of another head.
  z.strictObject({
    type: z.literal('pull_request.verdict_given'),
    batchId: BatchId,
    pullRequest: PullRequestUrl,
    head: CommitSha,
    name: NonEmpty,
    reviewed: NonEmpty,
    leftOut: NonEmpty.exactOptional(),
    by: NonEmpty,
    via: Surface,
    at: Timestamp,
  }),
  // A review asked of the `head` of an open pull request: of `files`, of what changed `since` the
  // commit the last finished review read, or of every changed file, at the `effort` named for it
  // alone. One of every file ends the verdicts given on that head before it.
  z.strictObject({
    type: z.literal('pull_request.review_asked'),
    batchId: BatchId,
    pullRequest: PullRequestUrl,
    head: CommitSha,
    files: z.array(NonEmpty).min(1).max(MOST_REVIEW_FILES).exactOptional(),
    since: CommitSha.exactOptional(),
    effort: Effort.exactOptional(),
    by: NonEmpty,
    via: Surface,
    at: Timestamp,
  }),
  // serve started the batch's `review`th asked review, counted from 1, and how it ended. One
  // started with no end is one serve did not outlive, which is not started again.
  z.strictObject({
    type: z.literal('pull_request.review_started'),
    batchId: BatchId,
    review: z.int().positive(),
    at: Timestamp,
  }),
  z.strictObject({
    type: z.literal('pull_request.review_ended'),
    batchId: BatchId,
    review: z.int().positive(),
    end: ReviewEnd,
    at: Timestamp,
  }),
  // What was decided of one problem a review recorded; the latest holds. `always`: a person said
  // it is to hold for later changes too.
  z.strictObject({
    type: z.literal('pull_request.problem_decided'),
    batchId: BatchId,
    pullRequest: PullRequestUrl,
    number: z.int().positive(),
    // A string and a boolean in the type, so test overrides are written without assertions; the
    // log takes these two outcomes alone.
    outcome: z.string().regex(/^(fix|leave)$/),
    why: NonEmpty.exactOptional(),
    always: z.boolean().exactOptional(),
    by: NonEmpty,
    via: Surface,
    at: Timestamp,
  }),
  // The issue `issue` of `repo` names the pull request as one whose review missed it.
  z.strictObject({
    type: z.literal('pull_request.missed'),
    batchId: BatchId,
    pullRequest: PullRequestUrl,
    repo: Repo,
    issue: z.int().positive(),
    at: Timestamp,
  }),
  // `pullRequest` is to wait until `other` is merged, or that wait was taken back.
  z.strictObject({
    type: z.literal('pull_request.merge_after_set'),
    batchId: BatchId,
    pullRequest: PullRequestUrl,
    other: PullRequestUrl,
    by: NonEmpty,
    via: Surface,
    at: Timestamp,
  }),
  z.strictObject({
    type: z.literal('pull_request.merge_after_cleared'),
    batchId: BatchId,
    pullRequest: PullRequestUrl,
    other: PullRequestUrl,
    by: NonEmpty,
    via: Surface,
    at: Timestamp,
  }),
  // How the pull request `pullRequest` waits for stands, each time that changed.
  z.strictObject({
    type: z.literal('pull_request.awaited_read'),
    batchId: BatchId,
    pullRequest: PullRequestUrl,
    other: PullRequestUrl,
    state: z.string().regex(/^(open|merged|closed)$/),
  }),
  // A person handed the Barkeeper the right of `kind`, or took it back: it holds for the whole
  // Brewery from the Barkeeper's next command.
  z.strictObject({
    type: z.literal('right.granted'),
    kind: StoredRightKind,
    by: NonEmpty,
    via: Surface,
    at: Timestamp,
  }),
  z.strictObject({
    type: z.literal('right.revoked'),
    kind: StoredRightKind,
    by: NonEmpty,
    via: Surface,
    at: Timestamp,
  }),
  // A command of the Barkeeper was refused for want of the right of `kind`: its name and its batch,
  // none of the words it typed. Once for each, until a right changes.
  z.strictObject({
    type: z.literal('command.refused'),
    kind: StoredRightKind,
    command: NonEmpty,
    batchId: BatchId.exactOptional(),
    by: NonEmpty,
    via: Surface,
    at: Timestamp,
  }),
  // What the Barkeeper decided, recorded with the command that did it, so the engineer can check it.
  // It names an order and no batch, so it stays once rack's archive forgot the batch; `all` for
  // what is of the whole Brewery. A command that answered no stop has no `asked`, and a stop
  // Foedrum had no answer for no `suggested`.
  z.strictObject({
    type: z.literal('barkeeper.decided'),
    kind: StoredRightKind,
    command: NonEmpty,
    order: z.union([OrderRef, z.literal('all')]),
    // The questions asked, or at a stop with none its kind and step.
    asked: z
      .union([
        z.strictObject({ questions: z.array(NonEmpty).min(1) }),
        z.strictObject({ stop: NonEmpty, stepId: StepId.exactOptional() }),
      ])
      .exactOptional(),
    // Each question's recommended option, or the retry or rewind Foedrum recommended.
    suggested: z
      .union([
        z.strictObject({ answers: z.array(NonEmpty).min(1) }),
        z.strictObject({ command: z.literal('retry') }),
        z.strictObject({ command: z.literal('rewind'), toStepId: StepId }),
      ])
      .exactOptional(),
    // The answers given, the recipe chosen, the step rewound to or each count of foedrum.jsonc, old
    // and new; empty for any other command.
    answer: z.array(NonEmpty),
    reason: NonEmpty,
    // Only on a command run through `foedrum once`.
    engineerAsked: z.literal(true).exactOptional(),
    by: NonEmpty,
    via: Surface,
    at: Timestamp,
  }),
  // The command the Barkeeper would have given at the present stop of a batch, which ran nothing.
  // `kind` is the right that command needs.
  z.strictObject({
    type: z.literal('barkeeper.picked'),
    batchId: BatchId,
    kind: StoredRightKind,
    command: NonEmpty,
    // As `barkeeper.decided` records it.
    answer: z.array(NonEmpty),
    reason: NonEmpty,
    by: NonEmpty,
    via: Surface,
    at: Timestamp,
  }),
  // A pick beside the engineer's command that ended its stop, with who gave that command and when.
  // `kind` is the pick's. It names an order and no batch, so the count of how often the two agreed
  // stays once rack's archive forgot the batch.
  z.strictObject({
    type: z.literal('barkeeper.compared'),
    kind: StoredRightKind,
    order: OrderRef,
    picked: z.strictObject({ command: NonEmpty, answer: z.array(NonEmpty), reason: NonEmpty }),
    command: NonEmpty,
    answer: z.array(NonEmpty),
    // Only when an `answer`, picked or given, chose a recipe, which the `recipe` command does too.
    recipeAsked: z.literal(true).exactOptional(),
    by: NonEmpty,
    via: Surface,
    at: Timestamp,
  }),
  // A note the Barkeeper keeps for its later sessions. It names no batch, so it changes none.
  z.strictObject({
    type: z.literal('barkeeper.noted'),
    text: NonEmpty,
    by: NonEmpty,
    via: Surface,
    at: Timestamp,
  }),
  // A step only the engineer can do by hand, listed until a `hand_step.done` of its number. A number
  // is never given again.
  z.strictObject({
    type: z.literal('hand_step.added'),
    number: IssueNumber,
    text: NonEmpty,
    issue: OrderRef.exactOptional(),
    by: NonEmpty,
    via: Surface,
    at: Timestamp,
  }),
  z.strictObject({
    type: z.literal('hand_step.done'),
    number: IssueNumber,
    by: NonEmpty,
    via: Surface,
    at: Timestamp,
  }),
  // What the session of one `foedrum helper` used.
  z.strictObject({
    type: z.literal('helper.ran'),
    usage: Usage,
    by: NonEmpty,
    via: Surface,
    at: Timestamp,
  }),
  // The idempotency ledger for external side effects: each is applied at most once. `by` and `via`
  // say who gave a command on an issue; an effect the engine applies by itself has no giver.
  z.strictObject({
    type: z.literal('effect.applied'),
    key: EffectKeyText,
    result: z.unknown(),
    by: NonEmpty.exactOptional(),
    via: Surface.exactOptional(),
  }),
  // A person paused an order, or with no `order` the whole Brewery and its intake: no
  // new attempt of it starts. `stopAt`: when what still runs of it is stopped, with the IANA zone
  // of the machine it was given on.
  z
    .strictObject({
      type: z.literal('order.paused'),
      order: OrderRef.optional(),
      by: NonEmpty,
      via: Surface,
      why: NonEmpty.optional(),
      stopAt: Timestamp.optional(),
      zone: NonEmpty.optional(),
    })
    .refine(
      ({ stopAt, zone }) => (stopAt === undefined) === (zone === undefined),
      'Must name both when what runs is stopped (stopAt) and the zone it was given in, or neither',
    ),
  // A person lifted the pause of an order, or with no `order` every pause.
  z.strictObject({
    type: z.literal('order.continued'),
    order: OrderRef.optional(),
    by: NonEmpty,
    via: Surface,
  }),
  // Nothing of an order is left to do. It names no batch, so it outlives a forget of the order's.
  z.strictObject({ type: z.literal('order.ended'), order: OrderRef }),
  // A person wound the Brewery down: serve claims and starts nothing new, the batches
  // that brew go on, and serve stops once none brews.
  z.strictObject({
    type: z.literal('wind_down.started'),
    by: NonEmpty,
    via: Surface,
  }),
  // The wind-down ended: serve stopped on it, or the next serve found it left over.
  z.strictObject({ type: z.literal('wind_down.ended') }),
  // A new deadline for an attempt that has not started, or for a started one as its wait for an
  // evaluation issue begins or ends: `waitingSince` is there while it waits, which holds the
  // deadline.
  z.strictObject({
    type: z.literal('step.rescheduled'),
    ...step,
    deadlineAt: Timestamp,
    waitingSince: Timestamp.exactOptional(),
  }),
  // What a brewer's attempt read, recorded right before its step.finished, by the engine's clock.
  z.strictObject({
    type: z.literal('attempt.read'),
    ...step,
    at: Timestamp,
    ...AttemptReads.shape,
  }),
  // The session id of a started attempt whose agent picks its own, once the agent gave it.
  z.strictObject({
    type: z.literal('attempt.session'),
    ...step,
    at: Timestamp,
    sessionId: SessionId,
  }),
  // The proposal a scheduled prove attempt proves, and the attempt of an earlier batch it runs
  // again, recorded before the attempt starts.
  z.strictObject({
    type: z.literal('proof.chosen'),
    ...step,
    proposal: PathSafeId,
    source: ProposalSource,
  }),
  // A person's "continue" approved the source issue of the scheduled prove attempt as it was up to
  // `upTo`, for that proof alone: the source's own approval is unchanged.
  z.strictObject({
    type: z.literal('proof.approved'),
    ...step,
    upTo: Timestamp,
    by: NonEmpty,
    via: Surface,
  }),
]);
export type Event = z.infer<typeof Event>;
