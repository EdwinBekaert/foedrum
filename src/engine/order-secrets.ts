// The scan of a claimed issue before its brewers read it: the text they read, its title with its
// body by its opener and each comment by its author, is scanned with no model and then
// cleaned by the sanitizer brewer. A part is checked once per change, recorded per
// target issue; what looks like a secret stops the batch on `sanitize`, showing who wrote it, the
// line and the kind, never the text. A part the sanitizer changed is edited on GitHub by Foedrum,
// and the stop shows the lines before and after.

import { commitCandidates } from '../formats/commit-scan.ts';
import { findSecrets, type IsCommit } from '../formats/secrets.ts';
import {
  type CheckedPart,
  type CleanedShown,
  type Cleaning,
  MAX_CLEANED_LINE,
  MAX_CLEANED_REASON,
  MAX_CLEANED_REFUSAL,
  MOST_CLEANED_LINES,
  MOST_ORDER_SECRETS,
  type OrderPart,
  type OrderSecret,
  type StuckReason,
} from '../schemas/events.ts';
import { withinLimit } from '../schemas/out-doc.ts';
import { isMarkedComment } from './claim-effects.ts';
import type { Batch, State } from './fold.ts';
import { same } from './issue-claims.ts';
import { type Approval, approves, type OrderActivity } from './order-changes.ts';
import { oneLine } from './stuck-text.ts';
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

/** The one question a batch whose issue held text aimed at an AI agent asks. */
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

/**
 * Runs the sanitizer brewer over `parts` of the claimed issue of `batch`, whose repository's own
 * sanitizer is the one that runs when it has one: one answer per part, in any order.
 */
export type OrderSanitizer = (
  parts: readonly SanitizeInput[],
  signal?: AbortSignal,
  batch?: Batch,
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
export const unchecked = (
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
  /** Runs the sanitizer brewer over the parts the secret scan passed. */
  sanitize: OrderSanitizer;
  /** Edits a part the sanitizer changed on GitHub. */
  edit: OrderEdit;
}

/**
 * Told by the gate before it edits anything: the first parts it is about to edit, as they stand
 * now, how many more, and the parts that need no edit, so a driver can keep them before the edits
 * start.
 */
export type OrderCleaning = (
  cleaned: readonly CleanedPart[],
  more: number,
  passed: CheckedPart[],
) => void;

/**
 * The gate the driver runs before each attempt of a claimed order that reads its issue: reads the
 * parts, scans each one not yet in `checked` for secrets, and has the sanitizer clean what passed;
 * a part it changed is edited on GitHub, after `planned` is told.
 */
export type OrderSecretGate = (
  batch: Batch,
  checked: readonly CheckedPart[],
  signal?: AbortSignal,
  planned?: OrderCleaning,
) => Promise<OrderSecretScan>;

/** `text` with LF line ends: a comment typed in GitHub's editor has CRLF, the sanitizer writes LF. */
const lf = (text: string): string => text.replaceAll('\r\n', '\n');

/** Whether `after` is `before` with spans removed and nothing added, which is all the sanitizer may do. */
const onlyRemoves = (before: string, after: string): boolean => {
  let at = 0;
  for (const char of after) {
    const found = before.indexOf(char, at);
    if (found < 0) return false;
    at = found + char.length;
  }
  return true;
};

/** The part of `text` that changed: its lines between the first and the last that differ, `before` and `after`. */
export const changedLines = (
  before: string,
  after: string,
): { before: string[]; after: string[] } => {
  const was = lf(before).split('\n');
  const is = lf(after).split('\n');
  let start = 0;
  while (start < was.length && start < is.length && was[start] === is[start]) start++;
  let end = 0;
  while (
    end < was.length - start &&
    end < is.length - start &&
    was[was.length - 1 - end] === is[is.length - 1 - end]
  ) {
    end++;
  }
  return { before: was.slice(start, was.length - end), after: is.slice(start, is.length - end) };
};

/** `lines` within what a stop shows: the first ones, the last of them saying how many more there are. */
const shownLines = (lines: readonly string[]): string[] => {
  const over = lines.length > MOST_CLEANED_LINES;
  const first = over ? lines.slice(0, MOST_CLEANED_LINES - 1) : lines;
  return [
    ...first.map((line) => withinLimit(line, MAX_CLEANED_LINE, 'cleaned')),
    ...(over ? [`[and ${lines.length - first.length} more lines]`] : []),
  ];
};

/** A part Foedrum cleaned or could not edit, as a stop shows it: the lines that changed, never more. */
export const cleanedShown = ({
  part,
  by,
  before,
  after,
  reason,
  refusal,
}: CleanedPart & { refusal?: string }): CleanedShown => {
  const lines = changedLines(before, after);
  return {
    part,
    ...(by === undefined ? {} : { by }),
    before: shownLines(lines.before),
    after: shownLines(lines.after),
    reason: onLine(reason, MAX_CLEANED_REASON, 'reason'),
    ...(refusal === undefined ? {} : { refusal: onLine(refusal, MAX_CLEANED_REFUSAL, 'refusal') }),
  };
};

/** `text` on one line, within `max` characters. */
const onLine = (text: string, max: number, field: string): string =>
  withinLimit(oneLine(text), max, field);

/** What a stop on cleaned text says of the edit: Foedrum made it, or GitHub refused and the lines are the engineer's to change. */
export const cleanedWhat = ({ parts }: Pick<Cleaning, 'parts'>): string =>
  parts.some(({ refusal }) => refusal !== undefined)
    ? 'GitHub refused Foedrum the edit, so the lines marked - are yours to change or remove by hand'
    : 'Foedrum edited it, the lines marked - out and the lines marked + in';

/**
 * What a stop on cleaned text shows, a line each: the part, who wrote it, why it changed and what
 * GitHub said when it refused the edit, then its lines before (`-`) and after (`+`), and how many
 * parts more changed; `shown` writes a text a person or a model wrote as the surface shows it.
 */
export const cleaningLines = (
  { parts, more }: Pick<Cleaning, 'parts' | 'more'>,
  shown: (text: string) => string,
  who: (login: string) => string = shown,
): string[] => [
  ...parts.flatMap(({ part, by, before, after, reason, refusal }) => [
    `${part.what === 'issue' ? 'the issue' : `comment ${part.comment}`} by ${by === undefined ? 'a deleted account' : who(by)}: ${shown(reason)}${refusal === undefined ? '' : `; GitHub refused the edit: ${shown(refusal)}`}`,
    ...before.map((line) => `- ${shown(line)}`),
    ...after.map((line) => `+ ${shown(line)}`),
  ]),
  ...(more > 0 ? [`and ${more} more`] : []),
];

export const createOrderSecretGate =
  ({ parts, commits, sanitize, edit }: OrderSecretGateOptions): OrderSecretGate =>
  async (batch, checked, signal, planned) => {
    const { repo } = batch;
    if (repo === undefined) throw new Error(`batch ${batch.id} has no target repository to scan`);
    const read = await parts(batch, signal);
    const pending = unchecked(read, checked);
    const words = commitCandidates(pending.map(({ text }) => text).join('\n'));
    const known = words.length === 0 ? new Set<string>() : await commits(repo, words, signal);
    const isCommit = (sha: string) => known.has(sha.toLowerCase());
    const scan = scanOrderParts(read, checked, isCommit);
    if (scan.kind !== 'clear' || pending.length === 0) return scan;
    const answers = await sanitize(
      pending.map(({ part, by, text }) => ({ part, ...(by === undefined ? {} : { by }), text })),
      signal,
      batch,
    );
    const unasked = answers.find(
      ({ part }) => !pending.some((each) => partKey(each.part) === partKey(part)),
    );
    if (unasked !== undefined) {
      throw new Error(
        `the sanitizer answered for ${partKey(unasked.part)}, which it was not given`,
      );
    }
    const changed = pending.flatMap((each): CleanedPart[] => {
      const key = partKey(each.part);
      const [answer, ...more] = answers.filter(({ part }) => partKey(part) === key);
      if (answer === undefined) throw new Error(`the sanitizer left ${key} out of its answer`);
      if (more.length > 0) throw new Error(`the sanitizer answered ${key} twice`);
      if (answer.unchanged || lf(answer.text) === lf(each.text)) return [];
      if (answer.reason.trim() === '') throw new Error(`the sanitizer gave no reason for ${key}`);
      // Its text is model output on a stranger's words: it may only have removed some of them.
      if (!onlyRemoves(each.text, answer.text)) {
        throw new Error(`the sanitizer's text for ${key} holds text the part did not`);
      }
      // Nothing it wrote may reach GitHub with what looks like a secret in it.
      if (findSecrets(answer.text, isCommit).length > 0) {
        throw new Error(`the sanitizer's text for ${key} looks like it holds a secret`);
      }
      const { part, by, at, text } = each;
      return [
        {
          part,
          ...(by === undefined ? {} : { by }),
          at,
          before: text,
          after: answer.text,
          reason: answer.reason,
        },
      ];
    });
    // A person may have changed a part while the sanitizer ran, for minutes: nothing read that text.
    // An edit is followed by a stop, after which what else changed is read again, so only the parts
    // to edit must stand. With none to edit the attempt starts, so every part the sanitizer was given
    // must. A part checked before is not compared: the plan refuses a body edited since.
    const mustStand: readonly Pick<CleanedPart, 'part' | 'at' | 'before'>[] =
      changed.length > 0
        ? changed
        : pending.map(({ part, at, text }) => ({ part, at, before: text }));
    const now = await parts(batch, signal);
    for (const { part, at, before } of mustStand) {
      const current = now.find((each) => partKey(each.part) === partKey(part));
      if (current?.text !== before || current.at !== at) {
        throw new Error(`${partKey(part)} changed while the sanitizer ran`);
      }
    }
    // `scan` is clear: each pending part as it stood is what passed.
    if (changed.length === 0) return scan;
    const shown = changed.slice(0, MOST_ORDER_SECRETS);
    const passed = scan.checked.filter(
      ({ part }) => !changed.some((each) => partKey(each.part) === partKey(part)),
    );
    planned?.(shown, changed.length - shown.length, passed);
    // Every part is edited, so what GitHub refused is shown whole, whatever it did with the others.
    const done: CleanedPart[] = [];
    const refused: RefusedPart[] = [];
    for (const cleaned of changed) {
      const result = await edit(batch, cleaned.part, cleaned.after, signal);
      if (result.kind === 'edited') done.push({ ...cleaned, at: result.at });
      else refused.push({ ...cleaned, refusal: result.refusal });
    }
    if (refused.length > 0) {
      const first = refused.slice(0, MOST_ORDER_SECRETS);
      return { kind: 'refused', refused: first, more: refused.length - first.length };
    }
    return {
      kind: 'cleaned',
      cleaned: done.slice(0, MOST_ORDER_SECRETS),
      more: done.length - shown.length,
      checked: scan.checked.map(({ part, at }) => ({
        part,
        at: done.find((each) => partKey(each.part) === partKey(part))?.at ?? at,
      })),
    };
  };
