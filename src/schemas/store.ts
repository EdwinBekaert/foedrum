// The event store's own records: effect keys, leases, the state branch's pushed-through marker, the
// results the ledger keeps of effects, and the commit sha they and the events share
// (docs/design/engine/event-store.md).

import { parseJson } from '../formats/json.ts';
import { PathSafeId } from './ids.ts';
import { z } from './zod.ts';

const Filled = z.string().min(1);
const Attempt = z.int().positive();

/** The key of an effect of an attempt. */
export const AttemptEffectKey = z.strictObject({
  batchId: PathSafeId,
  stepId: PathSafeId,
  attempt: Attempt,
  effect: Filled,
});
export type AttemptEffectKey = z.infer<typeof AttemptEffectKey>;

/** The key of an effect of a batch rather than one of its attempts. */
export const BatchEffectKey = z.strictObject({ batchId: PathSafeId, effect: Filled });
export type BatchEffectKey = z.infer<typeof BatchEffectKey>;

/**
 * The batch id the ledger keys what a command on an issue did under. No batch has it: a batch of an
 * issue is named by the issue's number.
 */
export const ISSUE_LEDGER = 'issues';

/** The key of an external side effect: applied at most once (invariant I4). */
export const EffectKey = z.union([AttemptEffectKey, BatchEffectKey]);
export type EffectKey = z.infer<typeof EffectKey>;

/** The parts of an effect key in the order of its text: an attempt's four, or a batch's two. */
export const EffectKeyParts = z.union([
  z.tuple([PathSafeId, PathSafeId, Attempt, Filled]),
  z.tuple([PathSafeId, Filled]),
]);

/** The parts of an attempt key, the `attemptKey` of a lease, in the order of its text. */
export const AttemptKeyParts = z.tuple([PathSafeId, PathSafeId, Attempt]);

// The shape of a canonical text, so the generated JSON Schema rejects most other texts too; the
// refinement is the exact check. Every canonical text matches its shape.
const jsonString = String.raw`"(?:[^"\\]|\\.)+"`;
const attemptNumber = '[1-9][0-9]*';

/** Text written exactly as `JSON.stringify` writes valid `parts`, so each key has one text only. */
const canonicalText = (parts: z.ZodType, shape: RegExp, message: string) =>
  z
    .string()
    .regex(shape, message)
    .refine((text) => {
      const parsed = parts.safeParse(parseJson(text));
      // One key, one text: otherwise two spellings of a key would both pass the UNIQUE index.
      return parsed.success && JSON.stringify(parsed.data) === text;
    }, message);

/**
 * The canonical text of an effect key: the JSON array `[batchId, stepId, attempt, effect]`, or
 * `[batchId, effect]` for an effect of a batch, so no part can collide with a separator, written
 * exactly as `JSON.stringify` writes it.
 */
export const EffectKeyText = canonicalText(
  EffectKeyParts,
  new RegExp(String.raw`^\[${jsonString},(?:${jsonString},${attemptNumber},)?${jsonString}\]$`),
  'Must be a canonical effect key: ["batchId","stepId",attempt,"effect"] or ["batchId","effect"]',
);

/**
 * The canonical text of an attempt key, the `attemptKey` of a lease: the JSON array
 * `[batchId, stepId, attempt]`, the only text the supervisor can match to an attempt.
 */
export const AttemptKeyText = canonicalText(
  AttemptKeyParts,
  new RegExp(String.raw`^\[${jsonString},${jsonString},${attemptNumber}\]$`),
  'Must be a canonical attempt key: ["batchId","stepId",attempt]',
);

// A full commit id: 40 lowercase hex characters, a SHA-1 id. Foedrum supports SHA-1 repositories
// only; a 64-character SHA-256 id is refused where it enters.
/** A full commit id as a pattern, which the scans for ids in other text build on too. */
export const COMMIT_HEX = '[0-9a-f]{40}';
const COMMIT_ID = new RegExp(`^${COMMIT_HEX}$`);
const SHA256_ID = /^[0-9a-f]{64}$/;

/** Whether `text` is a full commit id, the one check `CommitSha` and every git reader use. */
export const isCommitSha = (text: string): boolean => COMMIT_ID.test(text);

/**
 * Why `text` is no full commit id: a SHA-256 one is named as not supported, any other gets
 * `otherwise`.
 */
export const noCommitSha = (text: string, otherwise = `${text} is no full commit sha`): string =>
  SHA256_ID.test(text)
    ? `${text} is a SHA-256 commit id: Foedrum supports SHA-1 repositories only`
    : otherwise;

const SHORT_COMMIT = /^[0-9a-f]{12}$/;

/**
 * Whether `text` is the name of a commit in 12 lowercase hex characters, the form a stocktake's
 * findings file gives, and nothing else: it may reach git only after this check.
 */
export const isShortCommit = (text: string): boolean => SHORT_COMMIT.test(text);

export const CommitSha = z
  .string()
  .regex(
    COMMIT_ID,
    'Must be a full commit sha: 40 lowercase hex characters (SHA-1 repositories only)',
  );

/** The most findings the ledger keeps of one refused push. */
export const MAX_REFUSED = 50;

/**
 * What the secret scan found in a batch's commits: the commit, the place (the file's path as git
 * shows it, `message`, or why neither can be named) and the kind, never the text; the line, in the
 * file as the commit has it or in the message, where one holds it.
 */
export const ScanFinding = z.strictObject({
  commit: CommitSha,
  place: Filled,
  line: z.number().int().positive().optional(),
  kind: Filled,
});
export type ScanFinding = z.infer<typeof ScanFinding>;

/** The most sensitive files the ledger names of one push. */
export const MAX_SENSITIVE = 50;

/**
 * The files of a batch's change that match its repository's sensitive paths: how many, and the
 * first `MAX_SENSITIVE` of them as git named them.
 */
export const SensitiveFiles = z.strictObject({
  count: z.int().min(1),
  files: z.array(Filled).min(1).max(MAX_SENSITIVE),
  /** The modules the batch's test map adds with `coverage: none`. */
  unmeasured: z.array(Filled).min(1).max(MAX_SENSITIVE).optional(),
});
export type SensitiveFiles = z.infer<typeof SensitiveFiles>;

/** Files of one kind a person should look at before merging: how many, the first 50. */
const LookFiles = z.strictObject({
  count: z.int().min(1),
  files: z.array(Filled).min(1).max(MAX_SENSITIVE),
});

/**
 * A dependency a manifest's change adds, removes or changes, each side as its reader names it (a
 * version, a git URL with its ref, a project path); or a manifest its reader could not read at
 * `at`, of which nothing else is said.
 */
export const DependencyChange = z.discriminatedUnion('kind', [
  z.strictObject({ manifest: Filled, kind: z.literal('added'), name: Filled, to: Filled }),
  z.strictObject({ manifest: Filled, kind: z.literal('removed'), name: Filled, from: Filled }),
  z.strictObject({
    manifest: Filled,
    kind: z.literal('changed'),
    name: Filled,
    from: Filled,
    to: Filled,
  }),
  z.strictObject({ manifest: Filled, kind: z.literal('unread'), at: CommitSha, why: Filled }),
]);
export type DependencyChange = z.infer<typeof DependencyChange>;

/**
 * What a batch's change holds that a person should always look at before merging, found by fixed
 * checks on its files and manifests: never a model's say, never a block.
 */
export const LookBeforeMerging = z.strictObject({
  dependencies: z
    .strictObject({
      count: z.int().min(0),
      changes: z.array(DependencyChange).max(MAX_SENSITIVE),
      /** How many changed manifests were left unread past the limit. */
      left: z.int().positive().optional(),
    })
    // Recorded for a change, or for manifests left unread, which may hold one.
    .refine(({ changes, left }) => changes.length > 0 || left !== undefined)
    .optional(),
  locks: LookFiles.optional(),
  ci: LookFiles.optional(),
  migrations: LookFiles.optional(),
});
export type LookBeforeMerging = z.infer<typeof LookBeforeMerging>;

/** The most changed files a push's size names, the largest first. */
export const MAX_SIZED = 100;

/**
 * How large a batch's change is, for the merge brief's read-first line, lock files left out: its
 * changed lines, added and deleted, its files, a binary one too, and the largest files with
 * their lines, a binary one never, the most lines first.
 */
export const ChangeSize = z.strictObject({
  lines: z.int().min(0),
  files: z.int().min(1),
  largest: z.array(z.strictObject({ path: Filled, lines: z.int().min(0) })).max(MAX_SIZED),
});
export type ChangeSize = z.infer<typeof ChangeSize>;

/**
 * The result the ledger keeps for the push of the openPullRequest action: the branch,
 * the commit and the revision it was resolved from. A push that went may keep `sensitive`, `look`,
 * `size`, and `replaced`, the tip of an ended batch's bottle branch a round 1 push went over. The
 * rest say why nothing was pushed: the base holds every commit (`empty`), the secret scan's
 * findings (`refused`), a later round found the branch at another commit than the round before
 * pushed (`moved`) or gone (`gone`), an open pull request holds the branch (`held`: the branch's
 * tip and that pull request, an open one or the newest, ended at another tip), or the remote's
 * reason (`rejected`).
 */
export const PushResult = z.strictObject({
  branch: Filled,
  commit: CommitSha,
  from: Filled,
  empty: z.literal(true).optional(),
  refused: z.array(ScanFinding).min(1).max(MAX_REFUSED).optional(),
  sensitive: SensitiveFiles.optional(),
  look: LookBeforeMerging.optional(),
  size: ChangeSize.optional(),
  moved: CommitSha.optional(),
  gone: z.literal(true).optional(),
  replaced: CommitSha.optional(),
  held: z.strictObject({ tip: CommitSha, pullRequest: Filled }).optional(),
  rejected: Filled.optional(),
});
export type PushResult = z.infer<typeof PushResult>;

/**
 * The result the ledger keeps for the pull request of the openPullRequest action: its URL, with
 * `draftless` when it opened ready because its repository cannot have drafts, or a retry of the open
 * found it ready, which no draft mark would say.
 */
export const OpenedPullRequest = z.union([
  z.string(),
  z.strictObject({ url: z.string(), draftless: z.literal(true) }),
]);
export type OpenedPullRequest = z.infer<typeof OpenedPullRequest>;

/**
 * The result the ledger keeps for a later round's body of the openPullRequest action:
 * the digest of the body it wrote, the first 16 hex digits of its SHA-256, or why it left the
 * body as it was: a person or a bot edited it, or it carries no marker of the batch.
 */
export const BodyResult = z.union([
  z.strictObject({ digest: z.string().regex(/^[0-9a-f]{16}$/) }),
  z.strictObject({ left: z.enum(['edited', 'unmarked']) }),
]);
export type BodyResult = z.infer<typeof BodyResult>;

/**
 * What a revision of a pull request's sibling section recorded: the digest of the
 * section it wrote or found, and why it left the body as it was when it did.
 */
export const SiblingResult = z.strictObject({
  section: z.string().regex(/^[0-9a-f]{16}$/),
  /** How many of the order's sub-orders had a pull request it names. */
  opened: z.int().nonnegative(),
  left: z.enum(['edited', 'unmarked']).exactOptional(),
});
export type SiblingResult = z.infer<typeof SiblingResult>;

/** The most files the ledger names of one merge of the base that conflicts. */
export const MAX_CONFLICTS = 50;

/**
 * A file a merge left unmerged, as `git status` names it: its status, and whether it
 * holds no conflict marker, as a binary file or one a side deleted does not.
 */
export const KeptFile = z.strictObject({
  path: Filled,
  status: z.enum([
    'both modified',
    'both added',
    'both deleted',
    'added by us',
    'added by them',
    'deleted by us',
    'deleted by them',
  ]),
  unmarked: z.literal(true).optional(),
});
export type KeptFile = z.infer<typeof KeptFile>;

/**
 * The result the ledger keeps for the merge of the base into a batch's last check attempt before
 * its pull request: the base's commit as fetched, and the merge commit made, or the files the
 * merge conflicts in, so it was aborted; neither when the base had nothing new. A merge at the
 * start of a routed fix keeps its conflicts in progress for the brewer (`kept`): the files still
 * unmerged, at most `MAX_CONFLICTS`, and how many more.
 */
export const MergeResult = z
  .strictObject({
    base: CommitSha,
    merged: CommitSha.optional(),
    conflicts: z.array(Filled).min(1).max(MAX_CONFLICTS).optional(),
    kept: z
      .strictObject({
        files: z.array(KeptFile).max(MAX_CONFLICTS),
        more: z.int().nonnegative(),
      })
      .optional(),
  })
  .refine(
    (result) =>
      [result.merged, result.conflicts, result.kept].filter((one) => one !== undefined).length <= 1,
    { message: 'A merge made a commit, conflicts, or keeps its conflicts, never two of them' },
  );
export type MergeResult = z.infer<typeof MergeResult>;

/**
 * One line of a state-branch log file: `{"id":<positive integer>,"event":{…}}`, its event still
 * unread. Read from the branch, never written by this schema, so it has no JSON Schema file.
 */
export const BranchLogLine = z.strictObject({ id: z.int().positive(), event: z.unknown() });

/**
 * How far the state branch has the log: every event up to `eventId` is on the remote
 * branch, in `commit`. Kept in the store, never in the log, so it has no JSON Schema file.
 */
export const PushedThrough = z.strictObject({ eventId: z.int().nonnegative(), commit: CommitSha });
export type PushedThrough = z.infer<typeof PushedThrough>;

/**
 * The slowest parts of the last serve loop that took long, as the store keeps them. Kept in the
 * store's slow loop table, never in the log, so it has no JSON Schema file.
 */
export const LoopParts = z.array(
  z.strictObject({
    part: z.enum([
      'intake poll',
      'rack poll',
      'merged checks poll',
      'tick',
      'state branch flush',
      'drive',
      'effects',
      'drive ends',
      'cleanup',
    ]),
    batchId: Filled.exactOptional(),
    ms: z.int().nonnegative(),
  }),
);

/**
 * Which driver drives a batch until when: alive while `expiresAt` is in the future. The owner is
 * the driver's lock owner. Kept in the store's batch leases table, never in the log, so it has no
 * JSON Schema file.
 */
export const BatchLease = z.strictObject({
  batchId: PathSafeId,
  owner: PathSafeId,
  expiresAt: z.date(),
});
export type BatchLease = z.infer<typeof BatchLease>;

/**
 * Who holds an attempt (and its session) until when; alive while `expiresAt` is in the future.
 * Kept in the store's leases table, never in the log, so it has no JSON Schema file.
 */
export const Lease = z.strictObject({
  attemptKey: AttemptKeyText,
  owner: Filled,
  expiresAt: z.date(),
});
export type Lease = z.infer<typeof Lease>;

/**
 * The text of an attempt's out doc, kept in the store from the attempt's end until a flush puts it
 * on the state branch at `outDocPath`. Model output: stored, never followed. Kept in the
 * store's out docs table, never in the log, so it has no JSON Schema file.
 */
export const KeptOutDoc = z.strictObject({
  batchId: PathSafeId,
  stepId: PathSafeId,
  attempt: Attempt,
  text: z.string(),
});
export type KeptOutDoc = z.infer<typeof KeptOutDoc>;
