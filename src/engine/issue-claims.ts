// Claiming a target-repository issue across Breweries before brewing it: which issues the intake
// picks, the claim ref that exactly one Brewery creates, the marks people see, and the release
// when the batch ends (docs/design/intake/target-issues.md). This module decides; the GitHub layer
// implements `ClaimHost` and turns each due effect into an `EffectTarget`.

import { parseJson } from '../formats/json.ts';
import type { IntakeFilter } from '../schemas/brewery-config.ts';
import { ClaimRecord } from '../schemas/claim.ts';
import type { PullRequestOrigin } from '../schemas/events.ts';
import { MOST_EVIDENCE } from '../schemas/infection-verdict.ts';
import type { InfectionVerdict } from '../schemas/step-outcome.ts';
import type { BatchEffectKey } from '../schemas/store.ts';
import type { Lane } from './fold.ts';
import { withoutSecrets } from './out-doc-text.ts';
import { plainWithin, withoutClosingKeywords } from './plain-within.ts';
import { deciderBy } from './typed-by.ts';

/** Which issues of a repository a Brewery brews: all of `labels`, and `milestone` when set. */
export type { IntakeFilter };

/** The label a claimed issue carries until its claim is released. */
export const claimLabel = 'foedrum:claimed';

/** The label of an issue whose work a ticket took over, which nothing orders or claims. */
export const groupedLabel = 'foedrum:grouped';

/** The ref that claims `issue` in its repository: `refs/foedrum/claims/issues/<issue>`. */
export const claimRef = (issue: number): string => {
  if (!Number.isSafeInteger(issue) || issue < 1) {
    throw new RangeError(`The issue must be a positive integer, got ${issue}`);
  }
  return `refs/foedrum/claims/issues/${issue}`;
};

/** What the intake reads of a target-repository issue. */
export interface TargetIssue {
  number: number;
  state: 'open' | 'closed';
  /** GitHub lists pull requests among the issues. */
  pullRequest: boolean;
  labels: readonly string[];
  milestone: string | undefined;
  /** GitHub logins. */
  assignees: readonly string[];
  /** The GitHub login that opened the issue. */
  author: string;
  /** Its title, as its listing gives it. */
  title?: string;
  /** Why its body says it is not ready. The rest of the body is not read. */
  notReady?: string;
  /** When it was created on GitHub: its arrival in the intake's queue. */
  created: string;
  /**
   * How many open issues it is "blocked by" on GitHub, as its listing counts them
   * (`issue_dependencies_summary.blocked_by`): only an issue with some has its blockers read.
   */
  blockedBy: number;
  /**
   * Each adding of a label, oldest first, from the issue's events: read only for an
   * issue that passes every other check, and absent until then.
   */
  labelsAdded?: readonly LabelAdded[];
}

/** An issue another issue is "blocked by" on GitHub, in any repository. */
export interface Blocker {
  /** `owner/name` of the repository the blocker is in. */
  repo: string;
  number: number;
  /** `closed` whether it was completed or closed as not planned. */
  state: 'open' | 'closed';
}

/** A label added to an issue: who added it, undefined when that can't be told (a deleted account). */
export interface LabelAdded {
  label: string;
  by: string | undefined;
}

/** The Brewery that claims: its repository (`owner/name`) and its token's GitHub login. */
export interface Claimant {
  brewery: string;
  login: string;
}

export interface CandidateOptions {
  filter: IntakeFilter;
  claimant: Claimant;
  /** The issues of this repository that have a batch in this Brewery, in any lane. */
  brewed: ReadonlySet<number>;
  /**
   * The Brewery's `users`: only an issue whose filter labels one of them added last can become an
   * order, whoever opened it.
   */
  authors: readonly string[];
}

// GitHub compares logins, label names and repository names ignoring case.
export const same = (one: string, other: string): boolean =>
  one.toLowerCase() === other.toLowerCase();

/** Whether `issue` has all of the filter's labels, and its milestone when it names one. */
export const passesFilter = (
  issue: Pick<TargetIssue, 'labels' | 'milestone'>,
  filter: IntakeFilter,
): boolean =>
  filter.labels.every((wanted) => issue.labels.some((label) => same(label, wanted))) &&
  (filter.milestone === undefined || issue.milestone === filter.milestone);

/**
 * Whether `issue` passes every check of `isCandidate` but who added its labels, the one that needs
 * its events: open, filtered in, unassigned or ours, and not brewed, as `brewedIn` reads it: its
 * latest batch is not a cancelled one whose claim is released.
 */
export const mayBeCandidate = (
  issue: TargetIssue,
  options: Omit<CandidateOptions, 'authors'>,
): boolean => {
  const { filter, claimant, brewed } = options;
  return (
    issue.state === 'open' &&
    !issue.pullRequest &&
    passesFilter(issue, filter) &&
    !issue.labels.some((label) => same(label, groupedLabel)) &&
    // An issue assigned to a person is that person's; this Brewery's own user is its person.
    issue.assignees.every((assignee) => same(assignee, claimant.login)) &&
    !brewed.has(issue.number)
  );
};

/**
 * Why the filter's labels of `issue` do not make it an order: each label whose latest
 * adding is not by one of `users`, a deleted account's never counting, and no reading as nobody's.
 * Undefined when every one is.
 */
export const unapprovedLabels = (
  issue: TargetIssue,
  filter: IntakeFilter,
  users: readonly string[],
): string | undefined => {
  const added = issue.labelsAdded ?? [];
  const reasons = filter.labels.flatMap((label) => {
    const latest = added.findLast((each) => same(each.label, label));
    if (latest === undefined) return [`nobody in users added the label ${label}`];
    const { by } = latest;
    if (by === undefined) return [`the label ${label} was last added by a deleted account`];
    if (users.some((user) => same(user, by))) return [];
    return [`the label ${label} was last added by ${by}, who is not in users`];
  });
  return reasons.length === 0 ? undefined : reasons.join('; ');
};

/**
 * Whether the intake may claim `issue`: it may be one, and someone in `users` added each of its
 * filter's labels last. A target repository may be open to anyone, and so may the
 * labelling of its issues; who opened one counts for nothing.
 */
export const isCandidate = (issue: TargetIssue, options: CandidateOptions): boolean =>
  mayBeCandidate(issue, options) &&
  unapprovedLabels(issue, options.filter, options.authors) === undefined;

/** The code host side of a claim: the claim ref of an issue in a target repository. */
export interface ClaimHost {
  /**
   * Creates the claim ref of `issue`, pointing at a commit whose message is `message`;
   * `exists` when the ref is there already. Atomic: of two calls, at most one creates it.
   */
  create(
    repo: string,
    issue: number,
    message: string,
    signal?: AbortSignal,
  ): Promise<'created' | 'exists'>;
  /**
   * The commit the claim ref points at and that commit's message, or undefined when there is no
   * ref.
   */
  read(
    repo: string,
    issue: number,
    signal?: AbortSignal,
  ): Promise<{ sha: string; message: string } | undefined>;
  /**
   * Deletes the claim ref only while it still points at `sha`, in one step on the code host;
   * false when it points elsewhere or is gone.
   */
  delete(repo: string, issue: number, sha: string, signal?: AbortSignal): Promise<boolean>;
  /** Whether `issue` is the number of a pull request: the code host numbers both in one sequence. */
  isPullRequest(repo: string, issue: number, signal?: AbortSignal): Promise<boolean>;
}

/** How a claim went: created now, created by this Brewery before, or held by another. */
export type ClaimOutcome =
  | { kind: 'won' }
  | { kind: 'ours' }
  /** `by` is the Brewery the record names, or undefined when the record cannot be read. */
  | { kind: 'taken'; by: string | undefined };

// The Brewery a claim ref's message names for `issue`, or undefined when it names none. The ref
// was made by someone with push access, but its message is still read as untrusted text.
const claimedBy = async (
  host: ClaimHost,
  repo: string,
  issue: number,
  signal?: AbortSignal,
): Promise<{ found: false } | { found: true; sha: string; brewery: string | undefined }> => {
  const ref = await host.read(repo, issue, signal);
  if (ref === undefined) return { found: false };
  const record = ClaimRecord.safeParse(parseJson(ref.message));
  const brewery = record.success && record.data.issue === issue ? record.data.brewery : undefined;
  return { found: true, sha: ref.sha, brewery };
};

/** Claims `issue` in `repo` for the claimant's Brewery. */
export const claimIssue = async (
  host: ClaimHost,
  claim: {
    repo: string;
    issue: number;
    brewery: string;
    now: string;
    signal?: AbortSignal | undefined;
  },
): Promise<ClaimOutcome> => {
  const { repo, issue, brewery, now, signal } = claim;
  const message = JSON.stringify(ClaimRecord.parse({ brewery, issue, claimedAt: now }));
  if ((await host.create(repo, issue, message, signal)) === 'created') return { kind: 'won' };
  const holder = await claimedBy(host, repo, issue, signal);
  // Gone between creating and reading it: released in between; the next poll tries again.
  if (!holder.found || holder.brewery === undefined) return { kind: 'taken', by: undefined };
  return same(holder.brewery, brewery) ? { kind: 'ours' } : { kind: 'taken', by: holder.brewery };
};

/** Releases the claim when its record still names `brewery`; `gone` or `not_ours` otherwise. */
export const releaseClaim = async (
  host: ClaimHost,
  claim: { repo: string; issue: number; brewery: string; signal?: AbortSignal | undefined },
): Promise<'released' | 'gone' | 'not_ours'> => {
  const { repo, issue, brewery, signal } = claim;
  const holder = await claimedBy(host, repo, issue, signal);
  if (!holder.found) return 'gone';
  if (holder.brewery === undefined || !same(holder.brewery, brewery)) return 'not_ours';
  // Only the commit that was read: a claim made since then is someone else's.
  return (await host.delete(repo, issue, holder.sha, signal)) ? 'released' : 'not_ours';
};

/** How a pull request of a batch stands. */
export type PullRequestState = 'open' | 'merged' | 'closed';

/** The effects of a claimed batch's Brewery issue, by the name its key carries. */
export const orderEffects = {
  open: 'order.issue',
  reopen: 'order.reopen',
  /** The comment that names the head a claimed pull request is ordered at again, on the issue reopened. */
  head: 'order.head',
  close: 'release.order',
} as const;

/**
 * The Brewery issue that is the order of a claimed batch: the one the earlier batches of
 * the same issue left, and the batch's own once it is known.
 */
export interface ClaimOrder {
  /** `gone`: the batch's reopen found that a person deleted it, so the batch opens its own. */
  earlier?: { issue: number; gone?: true };
  issue?: number;
}

/** A batch of a claimed target-repository issue. */
export interface ClaimedBatch {
  batchId: string;
  repo: string;
  issue: number;
  lane: Lane;
  /** Its Brewery issue; absent as for a batch whose Brewery issue nothing opened yet. */
  order?: ClaimOrder;
  /**
   * The intake label of the repository, which a cancel removes from the issue; only the
   * keys count where the label does not matter, as in `claimStanding`.
   */
  intakeLabel: string;
  /**
   * Whether every sub-order of the breakdown its approved plan opened merged; absent for a batch
   * that was not split. Such a batch opens no pull request, so its claim waits for them.
   */
  splitMerged?: boolean | undefined;
  /**
   * Whether a person dropped every sub-order of it (the claim then ends without a pull request) or
   * only some (it ends, and a person decides on the target issue).
   */
  splitDropped?: 'all' | 'some' | undefined;
  /** How the release comment names the pull requests of the sub-orders that merged. */
  splitPullRequests?: string[] | undefined;
  /** Whether its claim ref is released already: a release before `release.target` owes no close. */
  refReleased?: boolean | undefined;
  /**
   * The pull request it claimed (`foedrum pr`), by its URL, with what a person approved of it:
   * the claim is of the pull request: its batch holds it until the pull request ends, a person
   * cancels the batch, or the batch is on tap with no pull request of its own open. Absent for a
   * claimed issue.
   */
  claimedPullRequest?: (PullRequestOrigin & { url: string }) | undefined;
  /**
   * The verdict and evidence of the answer that closed the bug report: the release
   * comments them on the target issue and closes it.
   */
  closed?: { verdict: InfectionVerdict; evidence: readonly string[] } | undefined;
}

/** What an effect of a claim does on the code host. */
export type ClaimEffect =
  | { kind: 'assign'; repo: string; issue: number; login: string }
  | { kind: 'add_label'; repo: string; issue: number; label: string }
  | { kind: 'remove_label'; repo: string; issue: number; label: string }
  | { kind: 'comment'; repo: string; issue: number; body: string }
  | { kind: 'release_ref'; repo: string; issue: number; brewery: string }
  /**
   * Opens the Brewery issue of the claimed `repo#issue` in `brewery`, with the title of the target
   * issue, or with `title` when it has one: whoever opened a pull request writes its title.
   */
  | {
      kind: 'open_order';
      repo: string;
      issue: number;
      brewery: string;
      title?: string;
      body: string;
    }
  /** Closes or reopens the issue `repo#issue`: the Brewery issue of a claimed batch, or its target issue. */
  | { kind: 'issue_state'; repo: string; issue: number; state: 'open' | 'closed' };

export interface DueClaimEffect {
  key: BatchEffectKey;
  effect: ClaimEffect;
}

type Release = 'cancelled' | 'merged' | 'closed' | 'no_pull_request' | 'on_tap';

// Why the claim ends now, or undefined while the batch is live or a pull request of it is open.
const releaseOf = (
  { lane, splitMerged, splitDropped, claimedPullRequest }: ClaimedBatch,
  pullRequest: (url: string) => PullRequestState,
): Release | undefined => {
  // A claimed pull request holds the claim while its batch is live, until the pull request merges
  // or closes or a person cancels the batch. Once the batch is on tap only its own pull requests
  // hold it, whatever the claimed one is, so that the author's next head can be ordered again.
  if (claimedPullRequest !== undefined) {
    if (lane.kind === 'on_tap') {
      return lane.pullRequests.some((url) => pullRequest(url) === 'open') ? undefined : 'on_tap';
    }
    const state = pullRequest(claimedPullRequest.url);
    if (state !== 'open') return state;
    return lane.kind === 'cancelled' ? 'cancelled' : undefined;
  }
  switch (lane.kind) {
    case 'ordered':
    case 'brewing':
    case 'conditioning':
    case 'stuck':
      return undefined;
    case 'cancelled':
      return 'cancelled';
    case 'on_tap': {
      const states = lane.pullRequests.map(pullRequest);
      // A split batch has none of its own: its sub-orders' pull requests are its work.
      if (states.length === 0 && splitMerged !== undefined) {
        if (!splitMerged) return undefined;
        return splitDropped === 'all' ? 'no_pull_request' : 'merged';
      }
      // `every` holds for no pull requests at all, which merged nothing.
      if (states.length === 0) return 'no_pull_request';
      if (states.includes('open')) return undefined;
      return states.every((state) => state === 'merged') ? 'merged' : 'closed';
    }
    default:
      return lane satisfies never;
  }
};

/**
 * Where the claim of a batch stands: `held` while the batch is live or a pull request of it has no
 * recorded end, `releasing` once its release is due and until `applied` has every effect of it,
 * then `released`.
 */
export const claimStanding = (
  batch: ClaimedBatch,
  pullRequest: (url: string) => PullRequestState,
  applied: (key: BatchEffectKey) => boolean,
): 'held' | 'releasing' | 'released' => {
  if (releaseOf(batch, pullRequest) === undefined) return 'held';
  // Only the keys count, and no key names the claimant: its Brewery and login are in the text.
  const release = claimEffectsDue(batch, { brewery: batch.repo, login: '' }, pullRequest);
  return release.every(({ key }) => applied(key)) ? 'released' : 'releasing';
};

/** The effect that releases the claim ref: the last of a release, so it is recorded when the rest are. */
export const releaseRef = 'release.ref';

// What the Brewery issue of a claimed pull request says its batches do about the head.
const headHolds = 'Its batches brew here, and stop when the head moves.';

// The assignee keeps every Brewery off an issue that is not done, until a person decides.
const available = ' Unassign the issue to make it available again.';

// A cancel takes the intake label away, so the issue starts over when a person puts it back; the
// assignee stays and keeps every other Brewery off it until it is unassigned.
const released: Record<Release, string> = {
  cancelled: `was cancelled.${available}`,
  merged: 'is done: its pull requests were merged.',
  closed: `ended: a pull request was closed without being merged.${available}`,
  no_pull_request: `ended without a pull request.${available}`,
  on_tap: 'is on tap.',
};

// A split batch merged nothing itself: its release says what its sub-orders did, and whether the
// target issue is closed with it or left to a person.
const splitReleased = ({ splitDropped, splitPullRequests }: ClaimedBatch): string =>
  splitDropped === undefined
    ? `is done: its sub-orders' pull requests were merged (${splitPullRequests?.join(', ')}), so this issue is closed.`
    : `ended: a sub-order was dropped, not built, so this issue stays open for a person to decide.${available}`;

/** The longest a line of evidence is on the report, after escaping: its own 300 characters at most, each perhaps escaped. */
const MOST_EVIDENCE_SHOWN = 1_000;

const found: Record<InfectionVerdict, string> = {
  not_a_bug: 'This does not look like a bug.',
  duplicate: 'This looks like a duplicate.',
  fixed_on_main: 'This looks fixed on main.',
  fixed_in_pull_request: 'This looks fixed in a pull request.',
  not_reproducible: 'This could not be reproduced.',
};

// A report closed by the verdict of its check gets the verdict in plain words and each line of its
// evidence, which a model wrote: closing keywords and then secrets left out, and Markdown, HTML and
// mentions shown as text. No commit is known here, so a full commit hash is cut to the short one
// before the scan reads it as a key. The lines are capped, as the event holds no cap of its own.
const closedReleased = ({ verdict, evidence }: NonNullable<ClaimedBatch['closed']>): string => {
  const lines = evidence.slice(0, MOST_EVIDENCE).map(
    (line) =>
      `- ${plainWithin(
        withoutSecrets(
          withoutClosingKeywords(line.replace(/\b[0-9a-f]{40}\b/gi, (sha) => sha.slice(0, 12))),
          '',
          () => false,
        ),
        MOST_EVIDENCE_SHOWN,
      )}`,
  );
  return `ended: its check says the report does not stand (\`${verdict}\`), so this issue is closed.\n\n${found[verdict]}\n\nEvidence:\n${lines.join('\n')}\n\nIf this is wrong, reopen the issue and say why.`;
};

/**
 * The effects of the batch's claim that are due, in the order to apply them: the marks while the
 * batch is live or its pull requests are open, the release once it is cancelled or every pull
 * request it opened is merged or closed. The ledger skips those already applied.
 */
export const claimEffectsDue = (
  batch: ClaimedBatch,
  claimant: Claimant,
  pullRequest: (url: string) => PullRequestState,
): DueClaimEffect[] => {
  const { batchId, repo, issue } = batch;
  const { brewery, login } = claimant;
  const due = (effect: string, does: ClaimEffect): DueClaimEffect => ({
    key: { batchId, effect },
    effect: does,
  });
  const { earlier, issue: order } = batch.order ?? {};
  const { claimedPullRequest } = batch;
  const release = releaseOf(batch, pullRequest);
  if (release === undefined) {
    // The Brewery issue comes after the marks, which keep other Breweries off the issue. A batch
    // ordered again keeps the one an earlier batch opened, reopened however it was closed (found
    // done while it is open), and opens its own when a person deleted it.
    const ordering: DueClaimEffect[] = [];
    if (earlier !== undefined) {
      ordering.push(
        due(orderEffects.reopen, {
          kind: 'issue_state',
          repo: brewery,
          issue: earlier.issue,
          state: 'open',
        }),
      );
      // The reopened issue still names the head of the batch that opened it; a deleted one opens
      // its own, which names this batch's.
      if (claimedPullRequest !== undefined && earlier.gone !== true) {
        ordering.push(
          due(orderEffects.head, {
            kind: 'comment',
            repo: brewery,
            issue: earlier.issue,
            body: `Batch \`${batchId}\` claimed the pull request ${repo}#${issue} again, at its head ${claimedPullRequest.head}. ${headHolds}`,
          }),
        );
      }
    }
    if (earlier === undefined || earlier.gone === true) {
      const target = `${repo}#${issue}`;
      ordering.push(
        due(orderEffects.open, {
          kind: 'open_order',
          repo,
          issue,
          brewery,
          ...(claimedPullRequest === undefined
            ? {
                body: `The order of ${target}, which this Brewery claimed. Its batches brew here, and their pull requests close ${target}, unless a plan splits the order into sub-orders, whose pull requests close nothing there.`,
              }
            : {
                title: `Pull request ${target}`,
                body: `The order of the pull request ${target}, which this Brewery claimed at its head ${claimedPullRequest.head}. ${headHolds}`,
              }),
        }),
      );
    }
    const label = due('claim.label', { kind: 'add_label', repo, issue, label: claimLabel });
    // A pull request's author keeps it: the claim only labels it.
    if (claimedPullRequest !== undefined) return [label, ...ordering];
    return [
      due('claim.assignee', { kind: 'assign', repo, issue, login }),
      label,
      due('claim.comment', {
        kind: 'comment',
        repo,
        issue,
        body: `The Brewery \`${brewery}\` is brewing this issue as batch \`${batchId}\`, and holds its claim until the batch ends. Its status is on its order's issue in that Brewery, for those who can see it. To release it by hand, delete the ref \`${claimRef(issue)}\` and unassign the issue.`,
      }),
      ...ordering,
    ];
  }
  const closeOrder = (opened: number) =>
    due(orderEffects.close, { kind: 'issue_state', repo: brewery, issue: opened, state: 'closed' });
  const { lane } = batch;
  // A merge closes the target issue, and its Brewery issue with it; a cancel closes the Brewery
  // issue with a comment saying who cancelled, by gh's login and not the user name the cancel
  // recorded, and takes the intake label off the target issue; otherwise both stay open. A split
  // batch's sub-orders close nothing there, so its release closes the target issue once none was
  // dropped; a report closed by its check's verdict closes both. A release
  // whose ref is gone owes no close, whatever its ledger lacks.
  const { closed } = batch;
  const closing: DueClaimEffect[] = [];
  // A cancelled batch closes it below, with its comment.
  if (
    order !== undefined &&
    lane.kind !== 'cancelled' &&
    (release === 'merged' || closed !== undefined)
  ) {
    closing.push(closeOrder(order));
  }
  const split = batch.splitMerged !== undefined;
  const closesTarget =
    closed !== undefined || (release === 'merged' && split && batch.splitDropped === undefined);
  if (closesTarget && batch.refReleased !== true) {
    closing.push(due('release.target', { kind: 'issue_state', repo, issue, state: 'closed' }));
  }
  // A batch of a claimed pull request on tap has done its review: its Brewery issue says so and is
  // closed, and `foedrum pr` orders the pull request again at its next head.
  if (release === 'on_tap' && order !== undefined) {
    closing.push(
      due('release.order_comment', {
        kind: 'comment',
        repo: brewery,
        issue: order,
        body: `Batch \`${batchId}\` is on tap, so this issue is closed. \`foedrum pr\` orders the pull request again.`,
      }),
      closeOrder(order),
    );
  }
  if (lane.kind === 'cancelled') {
    closing.push(
      due('release.intake', { kind: 'remove_label', repo, issue, label: batch.intakeLabel }),
    );
    if (order !== undefined) {
      closing.push(
        due('release.order_comment', {
          kind: 'comment',
          repo: brewery,
          issue: order,
          // A pull request that ended ended its batch: no person cancelled it.
          body:
            release === 'merged' || release === 'closed'
              ? `Batch \`${batchId}\` ended with its pull request, which was ${release}, so this issue is closed.`
              : `Batch \`${batchId}\` was cancelled by ${deciderBy(login, lane.via)}, so this issue is closed.`,
        }),
        closeOrder(order),
      );
    }
  }
  // The assignee stays: removing it would hand the issue to the next Brewery that polls.
  // The ref goes last, so the issue is never claimable while the marks are still on it.
  const ended =
    closed !== undefined
      ? closedReleased(closed)
      : release === 'merged' && split
        ? splitReleased(batch)
        : released[release];
  return [
    due('release.label', { kind: 'remove_label', repo, issue, label: claimLabel }),
    // A claimed pull request may be public and is its author's: a comment there would name the
    // Brewery and the batch, so it gets none.
    ...(claimedPullRequest === undefined
      ? [
          due('release.comment', {
            kind: 'comment',
            repo,
            issue,
            body: `The Brewery \`${brewery}\` released its claim on this issue: batch \`${batchId}\` ${ended}`,
          }),
        ]
      : []),
    ...closing,
    due(releaseRef, { kind: 'release_ref', repo, issue, brewery }),
  ];
};
