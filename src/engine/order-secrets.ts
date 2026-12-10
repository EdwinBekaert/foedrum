// The secret scan of a claimed issue (ADR 0359, ADR 0368): the text its brewers read, its title with
// its body by its opener and each comment by its author, is scanned with no model before any
// attempt that reads it starts. A part is scanned once per change, recorded per target issue; what
// looks like a secret stops the batch on `sanitize`, showing who wrote it, the line and the kind,
// never the text.

import type { IsCommit } from '../formats/secrets.ts';
import type { CheckedPart, OrderPart, OrderSecret } from '../schemas/events.ts';
import type { Batch, State } from './fold.ts';
import type { Approval, OrderActivity } from './order-changes.ts';

/** The one question a batch whose issue holds what looks like a secret asks. */
export const ORDER_SECRET_QUESTION =
  'The issue holds what looks like a secret. Continue once it is edited out, keep it as it is, or stop?';

/**
 * A part of a claimed issue its brewers read, as the reader gives it: `text` is the title, a line
 * break and the body for the issue's part (so the title is its line 1), or a comment's body.
 */
export interface OrderPartText {
  part: OrderPart;
  /** Its author's login; absent for a deleted account. */
  by?: string;
  /** When it last changed: for the issue's part, the latest of its creation, rename and body edit. */
  at: string;
  text: string;
}

/** What the scan of the parts not yet checked found. */
export type OrderSecretScan =
  /** Nothing: `checked` are the parts that passed now, each as it stood; empty when none was new. */
  | { kind: 'clear'; checked: CheckedPart[] }
  /** The first findings of the unchecked parts, in order, and how many more there were. */
  | { kind: 'found'; found: OrderSecret[]; more: number };

/**
 * The parts of `repo#issue` recorded as checked in any batch of that target issue, each with the
 * latest time recorded for it; a second order of the same issue starts from them.
 */
export const checkedPartsOf = (
  _state: State,
  _repo: string,
  _issue: number,
): readonly CheckedPart[] => {
  throw new Error('not implemented');
};

/** A claimed issue as GitHub gives it: its title and body, its opener and when it was created. */
export interface OrderIssueText {
  title: string;
  body: string;
  /** The opener's login; undefined for a deleted account. */
  opener: string | undefined;
  created: string;
}

/**
 * The parts of a claimed issue its brewers read, from the issue and its activity: the issue's part
 * by its opener, last changed at the latest of its creation, its renames and its body edits; and
 * each comment `approval` approved as it last changed, by its author, oldest first, Foedrum's own
 * marked comments (`login`) left out.
 */
export const orderPartsOf = (
  _issue: OrderIssueText,
  _activity: OrderActivity,
  _approval: Approval | undefined,
  _login: string,
): OrderPartText[] => {
  throw new Error('not implemented');
};

/**
 * Scans the parts not yet checked at their last change (a part is checked when `checked` holds it
 * at that time or later), whoever wrote them; a 40-character hexadecimal word `isCommit` knows is
 * no secret.
 */
export const scanOrderParts = (
  _parts: readonly OrderPartText[],
  _checked: readonly CheckedPart[],
  _isCommit: IsCommit,
): OrderSecretScan => {
  throw new Error('not implemented');
};

export interface OrderSecretGateOptions {
  /** Reads the parts of `batch`'s claimed issue its brewers would read; rejects when it cannot. */
  parts: (batch: Batch, signal?: AbortSignal) => Promise<OrderPartText[]>;
  /**
   * Which of the 40-character hexadecimal `words` are commits of the target repository's clone;
   * asked of no other text.
   */
  commits: (
    repo: string,
    words: readonly string[],
    signal?: AbortSignal,
  ) => Promise<ReadonlySet<string>>;
}

/**
 * The gate the driver runs before each attempt of a claimed order that reads its issue: reads the
 * parts, and scans each one not yet in `checked`.
 */
export type OrderSecretGate = (
  batch: Batch,
  checked: readonly CheckedPart[],
  signal?: AbortSignal,
) => Promise<OrderSecretScan>;

export const createOrderSecretGate =
  (_options: OrderSecretGateOptions): OrderSecretGate =>
  async () => {
    throw new Error('not implemented');
  };
