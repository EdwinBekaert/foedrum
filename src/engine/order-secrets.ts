// The secret scan of a claimed issue (ADR 1727): the text its brewers read, its title with
// its body by its opener and each comment by its author, is scanned with no model before any
// attempt that reads it starts. A part is scanned once per change, recorded per target issue; what
// looks like a secret stops the batch on `sanitize`, showing who wrote it, the line and the kind,
// never the text.

import { commitCandidates } from '../formats/commit-scan.ts';
import { findSecrets, type IsCommit } from '../formats/secrets.ts';
import {
  type CheckedPart,
  MOST_ORDER_SECRETS,
  type OrderPart,
  type OrderSecret,
  type StuckReason,
} from '../schemas/events.ts';
import { isMarkedComment } from './claim-effects.ts';
import type { Batch, State } from './fold.ts';
import { same } from './issue-claims.ts';
import { type Approval, approves, type OrderActivity } from './order-changes.ts';
import { sameRepo } from './task-tree.ts';

/** The one question a batch whose issue holds what looks like a secret asks. */
export const ORDER_SECRET_QUESTION =
  'The issue holds what looks like a secret. Continue once it is edited out, keep it as it is, or stop?';

/** What the stop tells the engineer to do about a secret on GitHub, wherever it is shown. */
export const SECRET_TO_DO =
  "Revoke the secret now, edit it out of the issue, and delete the original from the issue's edit history on GitHub.";

/**
 * What the scan found, one line each and how many more: the kind, the line, the part and who wrote
 * it, never the text; `shown` writes a login as the surface shows it.
 */
export const secretLines = (
  { found, more }: Pick<Extract<StuckReason, { kind: 'sanitize' }>, 'found' | 'more'>,
  shown: (login: string) => string = (login) => login,
): string[] => [
  ...found.map(({ part, by, line, kind }) => {
    const where = part.what === 'issue' ? 'the issue' : `comment ${part.comment}`;
    return `${kind} on line ${line} of ${where} by ${by === undefined ? 'a deleted account' : shown(by)}`;
  }),
  ...(more > 0 ? [`and ${more} more`] : []),
];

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

/** The one question a batch whose issue held text aimed at an AI agent asks (ADR 1729). */
export const ORDER_CLEANED_QUESTION =
  'The issue held text aimed at an AI agent. Continue once it is cleaned, or stop?';

/** A part of a claimed issue as the sanitizer brewer is given it. */
export interface SanitizeInput {
  part: OrderPart;
  /** Its author's login; absent for a deleted account. */
  by?: string;
  text: string;
}

/** What the sanitizer brewer says of one part: unchanged, or the whole part cleaned, with why. */
export type Sanitized =
  | { part: OrderPart; unchanged: true }
  | { part: OrderPart; unchanged: false; text: string; reason: string };

/** Runs the sanitizer brewer over `parts`: one answer per part, in any order. */
export type OrderSanitizer = (
  parts: readonly SanitizeInput[],
  signal?: AbortSignal,
) => Promise<Sanitized[]>;

/** What editing a part on GitHub came to: done, at the time GitHub gives the part now, or refused. */
export type OrderEditResult = { kind: 'edited'; at: string } | { kind: 'refused'; refusal: string };

/** Edits `part` of `batch`'s claimed issue on GitHub to `text` (the issue's part: title, line break, body). */
export type OrderEdit = (
  batch: Batch,
  part: OrderPart,
  text: string,
  signal?: AbortSignal,
) => Promise<OrderEditResult>;

/** A part Foedrum cleaned and edited on GitHub: who wrote it, its text before and after, and why. */
export interface CleanedPart {
  part: OrderPart;
  /** Its author's login; absent for a deleted account. */
  by?: string;
  /** When it last changed, which Foedrum's edit made it. */
  at: string;
  before: string;
  after: string;
  reason: string;
}

/** A part GitHub refused to edit: what the engineer changes or removes by hand, and what GitHub said. */
export interface RefusedPart extends CleanedPart {
  refusal: string;
}

/** What the scan of the parts not yet checked found. */
export type OrderSecretScan =
  /** Nothing: `checked` are the parts that passed now, each as it stood; empty when none was new. */
  | { kind: 'clear'; checked: CheckedPart[] }
  /** The first findings of the unchecked parts, in order, and how many more there were. */
  | { kind: 'found'; found: OrderSecret[]; more: number }
  /**
   * The sanitizer changed parts and Foedrum edited them all: the first of them, how many more, and
   * every part that passed, each as it stands after the edit.
   */
  | { kind: 'cleaned'; cleaned: CleanedPart[]; more: number; checked: CheckedPart[] }
  /** GitHub refused to edit some parts: the first of them and how many more; nothing is recorded. */
  | { kind: 'refused'; refused: RefusedPart[]; more: number };

const partKey = (part: OrderPart): string =>
  part.what === 'issue' ? 'issue' : `comment ${part.comment}`;

const later = (one: string, other: string): boolean => Date.parse(one) > Date.parse(other);

/**
 * The parts of `repo#issue` recorded as checked in any batch of that target issue, each with the
 * latest time recorded for it; a second order of the same issue starts from them.
 */
export const checkedPartsOf = (
  state: State,
  repo: string,
  issue: number,
): readonly CheckedPart[] => {
  const latest = new Map<string, CheckedPart>();
  for (const batch of state.batches.values()) {
    if (batch.issue !== issue || batch.repo === undefined || !sameRepo(batch.repo, repo)) continue;
    for (const checked of batch.checkedParts ?? []) {
      const key = partKey(checked.part);
      const known = latest.get(key);
      if (known === undefined || later(checked.at, known.at)) latest.set(key, checked);
    }
  }
  return [...latest.values()];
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
  issue: OrderIssueText,
  activity: OrderActivity,
  approval: Approval | undefined,
  login: string,
): OrderPartText[] => {
  const changed = [
    issue.created,
    ...activity.renamed.map(({ at }) => at),
    ...activity.edited.map(({ at }) => at),
  ];
  const issueAt = changed.reduce((latest, at) => (later(at, latest) ? at : latest));
  const comments = activity.comments
    .filter(({ updated }) => approves(approval, updated))
    .filter(({ by, body }) => !(by !== undefined && same(by, login) && isMarkedComment(body)))
    .sort((a, b) => Date.parse(a.created) - Date.parse(b.created) || a.id - b.id);
  return [
    {
      part: { what: 'issue' },
      ...(issue.opener === undefined ? {} : { by: issue.opener }),
      at: issueAt,
      text: `${issue.title}\n${issue.body}`,
    },
    ...comments.map(({ id, by, updated, body }) => ({
      part: { what: 'comment' as const, comment: id },
      ...(by === undefined ? {} : { by }),
      at: updated,
      text: body,
    })),
  ];
};

/** The parts not checked at their last change: a record at that time or later covers a part. */
const unchecked = (
  parts: readonly OrderPartText[],
  checked: readonly CheckedPart[],
): OrderPartText[] =>
  parts.filter(
    ({ part, at }) =>
      !checked.some((each) => partKey(each.part) === partKey(part) && !later(at, each.at)),
  );

/**
 * Scans the parts not yet checked at their last change (a part is checked when `checked` holds it
 * at that time or later), whoever wrote them; a 40-character hexadecimal word `isCommit` knows is
 * no secret.
 */
export const scanOrderParts = (
  parts: readonly OrderPartText[],
  checked: readonly CheckedPart[],
  isCommit: IsCommit,
): OrderSecretScan => {
  const pending = unchecked(parts, checked);
  const found: OrderSecret[] = pending.flatMap(({ part, by, at, text }) =>
    findSecrets(text, isCommit).map(({ line, kind }) => ({
      part,
      ...(by === undefined ? {} : { by }),
      at,
      line,
      kind,
    })),
  );
  if (found.length === 0) {
    return { kind: 'clear', checked: pending.map(({ part, at }) => ({ part, at })) };
  }
  const shown = found.slice(0, MOST_ORDER_SECRETS);
  return { kind: 'found', found: shown, more: found.length - shown.length };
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
  /** Runs the sanitizer brewer over the parts the secret scan passed (ADR 1729). */
  sanitize: OrderSanitizer;
  /** Edits a part the sanitizer changed on GitHub. */
  edit: OrderEdit;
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
  ({ parts, commits }: OrderSecretGateOptions): OrderSecretGate =>
  async (batch, checked, signal) => {
    const { repo } = batch;
    if (repo === undefined) throw new Error(`batch ${batch.id} has no target repository to scan`);
    const read = await parts(batch, signal);
    const words = commitCandidates(
      unchecked(read, checked)
        .map(({ text }) => text)
        .join('\n'),
    );
    const known = words.length === 0 ? new Set<string>() : await commits(repo, words, signal);
    const scan = scanOrderParts(read, checked, (sha) => known.has(sha.toLowerCase()));
    // The sanitizer runs over the parts the secret scan passed (ADR 1729).
    if (scan.kind === 'clear' && scan.checked.length > 0) throw new Error('not implemented');
    return scan;
  };
