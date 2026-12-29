// What a revision of a status comment records in the ledger: the comment it made or
// edited, and the digest of the text it showed. Never the text: the ledger is kept for good. And
// what a merge brief records: its comment and the record of the checks it was posted for.

import { PullRequestUrl } from './events.ts';
import { CommitSha } from './store.ts';
import { z } from './zod.ts';

/** The first 16 hex digits of a SHA-256. */
const Digest = z.string().regex(/^[0-9a-f]{16}$/);

export const StatusRevision = z.strictObject({
  comment: z.int().positive(),
  /** The first 16 hex digits of the SHA-256 of the text. */
  digest: Digest,
  /** Rendered while its batch had not ended; the ledger keeps revisions recorded without it. */
  open: z.literal(true).optional(),
});
export type StatusRevision = z.infer<typeof StatusRevision>;

/**
 * A merge brief posted on a pull request: its comment, and the record it was posted for,
 * the pull request, its head and the first 16 hex digits of the SHA-256 of the record's checks.
 */
export const MergeBrief = z.strictObject({
  comment: z.int().positive(),
  pullRequest: PullRequestUrl,
  head: CommitSha,
  digest: Digest,
  /** Posted while the Barkeeper decides what is ready: its pull request waits for a verdict. */
  awaitsVerdict: z.literal(true).optional(),
});
export type MergeBrief = z.infer<typeof MergeBrief>;

/** A guest brief posted on a claimed pull request: its comment. */
export const GuestBrief = z.strictObject({ comment: z.int().positive() });

/**
 * A merge brief or a guest brief hidden as outdated: its comment, hidden as GitHub's `OUTDATED`,
 * or gone when it was not there to hide.
 */
export const MergeBriefHidden = z.union([
  z.strictObject({ comment: z.int().positive(), hidden: z.literal('outdated') }),
  z.strictObject({ comment: z.int().positive(), gone: z.literal(true) }),
]);
export type MergeBriefHidden = z.infer<typeof MergeBriefHidden>;

/** A merge brief's pull request marked ready for review, or found so, which lifts a person's hold. */
export const MergeBriefReady = z.strictObject({ ready: z.literal(true) });
export type MergeBriefReady = z.infer<typeof MergeBriefReady>;

/**
 * A pull request turned back into a draft (`waited`: because it waits for another, so the end of
 * the wait may give it back), found a draft that Foedrum did not make (`held`: a person's, which no
 * brief marks ready while it stays one), or in a repository that cannot have drafts.
 */
export const MergeBriefDraft = z.union([
  z.strictObject({ draft: z.literal(true), waited: z.literal(true).optional() }),
  z.strictObject({ held: z.literal(true) }),
  z.strictObject({ draftless: z.literal(true) }),
]);
export type MergeBriefDraft = z.infer<typeof MergeBriefDraft>;
