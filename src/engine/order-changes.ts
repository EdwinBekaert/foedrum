// What changed on a claimed issue after someone in `users` approved it: its title, its
// body or a comment, after the latest adding of its intake label, or after the engineer's latest
// "continue". The driver checks it before each attempt of a claimed order that reads the issue
// starts, and asks the engineer when anything did; it never goes on by itself. The attempt's plan
// checks the title and the body again once it has read the body, and fails when either changed. A
// prove attempt reads the issue of its source the same way, and a review goes on without a text
// that changed.

import { type HeardComments, MOST_ORDER_CHANGES, type OrderChange } from '../schemas/events.ts';
import { isMarkedComment } from './claim-effects.ts';
import type { Batch } from './fold.ts';
import { type IntakeFilter, same } from './issue-claims.ts';
import { notRewrites } from './talk-rewrites.ts';
import { utcMinute } from './wall-clock.ts';

export type { OrderChange };

/** The one question a batch whose issue changed asks, which `foedrum answer` answers. */
export const ORDER_CHANGED_QUESTION =
  'The issue changed after it was approved: continue with it as it is now, or stop?';

/** The one question a proof whose source issue changed asks, which `foedrum answer` answers. */
export const PROOF_CHANGED_QUESTION =
  'The issue this proof runs again changed after it was approved: continue with it as it is now, or skip the proof?';

/** What a claimed issue's history says of it, from GitHub; every time an ISO date. */
export interface OrderActivity {
  /** Each adding of a label, oldest first; `by` undefined for a deleted account. */
  labelled: readonly { label: string; by: string | undefined; at: string }[];
  /** Each change of its title. */
  renamed: readonly { by: string | undefined; at: string }[];
  /** Each edit of its body. */
  edited: readonly { by: string | undefined; at: string }[];
  /** Set when GitHub has more edits of the body than `edited` holds. */
  moreEdits?: true;
  /** Its comments, each with when it was made and last changed. */
  comments: readonly {
    id: number;
    by: string | undefined;
    association: string;
    created: string;
    updated: string;
    body: string;
  }[];
}

/** The changes to ask about, the first few, how many more, and the latest one's time. */
export interface OrderChanges {
  changes: OrderChange[];
  more: number;
  upTo: string;
}

/** How GitHub says the author of a comment who decides an order's scope stands to its repository. */
export const MAINTAINERS: ReadonlySet<string> = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

/** Whether a comment is Foedrum's own: marked, and by `login`, since anyone can write a marker. */
export const isFoedrums = (by: string | undefined, body: string, login: string): boolean =>
  by !== undefined && same(by, login) && isMarkedComment(body);

/** The issue a claimed order brews, on GitHub, which every question about it links. */
export const issueUrl = (repo: string, issue: number): string =>
  `https://github.com/${repo}/issues/${issue}`;

/** What changed, as people read it: each change, who made it and when, and how many more. */
export const changesText = (
  { changes, more }: Pick<OrderChanges, 'changes' | 'more'>,
  shown: (login: string) => string = (login) => login,
): string => {
  const listed = changes.map((change) => {
    const what = change.what === 'comment' ? `comment ${change.comment}` : `the ${change.what}`;
    const by = change.by === undefined ? 'a deleted account' : shown(change.by);
    return `${what} by ${by} at ${utcMinute(change.at)}`;
  });
  return `${listed.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
};

export interface OrderCheckOptions {
  /** Reads a claimed issue's activity; rejects when it cannot. */
  activity: (repo: string, issue: number, signal?: AbortSignal) => Promise<OrderActivity>;
  /** The Brewery's `users`, who approve. */
  users: readonly string[];
  /** The Brewery's login, whose marked comments are Foedrum's own. */
  login: string;
  /** The intake filter of a target repository, whose labels approve its issues. */
  filterOf: (repo: string) => IntakeFilter | undefined;
}

/**
 * The highest id of a comment of `repo`#`issue` among the marks `heard` of an attempt's prompt; 0
 * when it has none there, as when the attempt recorded no marks.
 */
export const heardUpTo = (
  heard: readonly HeardComments[] | undefined,
  repo: string,
  issue: number,
): number =>
  Math.max(
    0,
    ...(heard ?? [])
      .filter((mark) => same(mark.repo, repo) && mark.issue === issue)
      .map(({ id }) => id),
  );

/**
 * What a prove attempt reads of its source's issue: the comments up to id `heardUpTo`, the highest
 * its source attempt heard (none when 0), those made by `heardBefore` (ms since the epoch) when the
 * session began with a limit stop, and the issue as a person's continue approved it for that proof
 * alone, up to `approvedUpTo`. A plan, or a review, asks the same way of the body it just read,
 * with no comment.
 */
export interface ProofReads {
  heardUpTo: number;
  heardBefore?: number | undefined;
  approvedUpTo: string | undefined;
}

/**
 * What changed on `batch`'s claimed issue since it was approved; undefined when nothing did. For a
 * prove attempt, `batch` is its source and `proof` says what the attempt reads of it.
 */
export type OrderCheck = (
  batch: Batch,
  signal?: AbortSignal,
  proof?: ProofReads,
) => Promise<OrderChanges | undefined>;

const later = (one: string, other: string): boolean => Date.parse(one) > Date.parse(other);
const latest = (times: readonly (string | undefined)[]): string | undefined =>
  times.reduce<string | undefined>(
    (found, at) => (at !== undefined && (found === undefined || later(at, found)) ? at : found),
    undefined,
  );

/** `at` in whole seconds, as GitHub gives a change's time: a change in the order's second counts. */
const wholeSecond = (at: string): string =>
  new Date(Math.floor(Date.parse(at) / 1000) * 1000).toISOString();

/**
 * When `batch`'s issue was last approved, undefined when it never was: a person's order when they
 * made it; else the moment each of the filter's labels had been added by someone in `users`, at or
 * before the order, since a label added later approves nothing the order took; and after either,
 * the engineer's latest "continue", up to what it was shown (`continued`), which is the later of the
 * batch's own and the one of a proof that runs it again, `proofUpTo`.
 */
export const approvedAt = (
  batch: Batch,
  { labelled }: Pick<OrderActivity, 'labelled'>,
  filter: IntakeFilter | undefined,
  users: readonly string[],
  proofUpTo?: string,
): Approval | undefined => {
  const ordered = (): string | undefined => {
    if (batch.orderedBy !== undefined && batch.orderedAt !== undefined) {
      return wholeSecond(batch.orderedAt);
    }
    const { orderedAt } = batch;
    const labels = filter?.labels ?? [];
    const each = labels.map((label) =>
      latest(
        labelled
          .filter(({ by }) => by !== undefined && users.some((user) => same(user, by)))
          .filter((added) => same(added.label, label))
          .filter(({ at }) => orderedAt === undefined || !later(at, orderedAt))
          .map(({ at }) => at),
      ),
    );
    if (labels.length === 0 || each.some((at) => at === undefined)) return undefined;
    return latest(each);
  };
  const by = ordered();
  const approvedUpTo = latest([batch.approvedUpTo, proofUpTo]);
  if (approvedUpTo !== undefined && (by === undefined || !later(by, approvedUpTo))) {
    return { at: approvedUpTo, continued: true };
  }
  return by === undefined ? undefined : { at: by, continued: false };
};

/**
 * When an issue was approved, and whether by the engineer's continue: a label or an order approves
 * the issue as it was before that second, since GitHub's times are whole seconds and a change in
 * it may not have been seen; a continue approves what it showed, up to and with `upTo`.
 */
export interface Approval {
  at: string;
  continued: boolean;
}

/**
 * Whether `approval` approved a change made at `at`: one before the second of a label or an order,
 * or one up to and with what a continue showed; none when there is no approval. Every other change
 * is one the order check asks about.
 */
export const approves = (approval: Approval | undefined, at: string): boolean =>
  approval !== undefined &&
  !later(at, approval.at) &&
  (approval.continued || later(approval.at, at));

/**
 * The changes of `activity` since `approval`, or every one when it is undefined: each change of the
 * title, each edit of the body, and each comment made or changed, by anyone but Foedrum, whose
 * comments are its login's that end in an effect marker. The first few by time, how
 * many more, and the latest one's time; undefined when there is none.
 */
export const changesSince = (
  activity: OrderActivity,
  approval: Approval | undefined,
  login: string,
): OrderChanges | undefined => {
  const after = ({ at }: { at: string }): boolean => !approves(approval, at);
  const byOf = (by: string | undefined) => (by === undefined ? {} : { by });
  const changes: OrderChange[] = [
    ...activity.renamed
      .filter(after)
      .map(({ by, at }) => ({ what: 'title' as const, ...byOf(by), at })),
    ...activity.edited
      .filter(after)
      .map(({ by, at }) => ({ what: 'body' as const, ...byOf(by), at })),
    ...activity.comments
      .filter(({ by, body }) => !isFoedrums(by, body, login))
      .map(({ id, by, updated }) => ({
        what: 'comment' as const,
        comment: id,
        ...byOf(by),
        at: updated,
      }))
      .filter(after),
  ].sort((one, other) => Date.parse(one.at) - Date.parse(other.at));
  const upTo = changes.at(-1)?.at;
  if (upTo === undefined) return undefined;
  const shown = changes.slice(0, MOST_ORDER_CHANGES);
  return { changes: shown, more: changes.length - shown.length, upTo };
};

/**
 * What decides whether the check asks about `batch`'s issue, and which of its titles its pull
 * request takes: a change since its approval, but for a claimed pull request, until a person's
 * continue, one since the moment it was ordered, by a person or by serve, whatever its labels.
 */
export const asksSince = (batch: Batch, approval: Approval | undefined): Approval | undefined => {
  const { claimedPullRequest, orderedAt } = batch;
  if (claimedPullRequest === undefined || orderedAt === undefined) return approval;
  if (approval?.continued === true) return approval;
  return { at: wholeSecond(orderedAt), continued: false };
};

/**
 * The check the driver runs before each attempt of a claimed order that reads its issue, a
 * brewer's or an action's, and the attempt's plan, or a review of the batch's pull request, runs
 * again once it has read the body: it reads the issue's activity and gives what changed since its
 * approval. A Brewery order is never checked:
 * no label approves it, and the Brewery is its users' own repository.
 */
export const createOrderCheck =
  ({ activity, users, login, filterOf }: OrderCheckOptions): OrderCheck =>
  async (batch, signal, proof) => {
    const { repo, issue } = batch;
    if (repo === undefined) return undefined;
    const told = await activity(repo, issue, signal);
    // A discussion's rewrite is the engineer's own text, whatever approval it came after.
    const read = {
      ...told,
      renamed: told.renamed.filter(notRewrites(batch.approvedEdits, 'title')),
      edited: told.edited.filter(notRewrites(batch.approvedEdits, 'body')),
    };
    const approval = approvedAt(batch, read, filterOf(repo), users, proof?.approvedUpTo);
    // A proof's brewer reads only the comments its source heard: a later one reaches no brewer.
    const heard =
      proof === undefined
        ? read
        : {
            ...read,
            comments: read.comments.filter(
              ({ id, created }) =>
                id <= proof.heardUpTo ||
                (proof.heardBefore !== undefined && Date.parse(created) <= proof.heardBefore),
            ),
          };
    if (changesSince(heard, asksSince(batch, approval), login) === undefined) return undefined;
    // A continue approves everything up to its time, so the question also names what is older than
    // the order and nobody approved.
    return changesSince(heard, approval, login);
  };
