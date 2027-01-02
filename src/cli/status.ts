// `foedrum status`: the open batches (every batch with --all) with their issue and state, and what
// each is doing or waiting for, and what its attempts took. The lane's words are shared with replay and brew. The states are
// docs/design/humans/states.md's.

import { followedPullRequests } from '../engine/approved-plan.ts';
import {
  batchState,
  type DoneHow,
  readyWords,
  stateWords,
  subOrdersDoneWords,
  waitingWords,
} from '../engine/batch-state.ts';
import { brokenNames, waitsForAsker } from '../engine/broken-project.ts';
import {
  type CheckSlots,
  mergedTreeRef,
  runningChecks,
  waitsForSlot,
} from '../engine/check-slots.ts';
import { claimOfOrder, claimOrderOf } from '../engine/claim-order-of.ts';
import { calledAs, orderName, saidAs } from '../engine/claim-orders.ts';
import {
  type Approval,
  attemptRecipeTypeOf,
  attemptsUnderWay,
  type Batch,
  type Failing,
  type Pause,
  type State,
  type Stop,
  stuckOnFailing,
} from '../engine/fold.ts';
import { awaitingOf } from '../engine/merge-after.ts';
import { mergeWaits, unreadyOnTap, unreadyWords } from '../engine/merge-wait.ts';
import { changesText } from '../engine/order-changes.ts';
import { batchRows } from '../engine/order-end.ts';
import { cleanedWhat, SECRET_TO_DO, secretLines } from '../engine/order-secrets.ts';
import { stopAtText } from '../engine/pauses.ts';
import { atGate, planApproval } from '../engine/plan-applied.ts';
import { planWaits, waitsFor } from '../engine/plan-waits.ts';
import { knownCommits } from '../engine/pull-request.ts';
import { fixRoundPaused, recipeHasWayBack, shownPause } from '../engine/pull-request-fix.ts';
import { counted, totalParts } from '../engine/receipt.ts';
import type { Recipes } from '../engine/recipes.ts';
import { reviewedAt, scopeLines } from '../engine/scope-review.ts';
import { type Repositories, recipesFor } from '../engine/shelf.ts';
import { byHandText } from '../engine/sibling-pull-requests.ts';
import { issueNumbers, refusedLines, sessionCommand, shortSha } from '../engine/status-comment.ts';
import { oneLine, verdictAt } from '../engine/stuck-text.ts';
import { plainReason } from '../engine/supervisor.ts';
import { sameRepo } from '../engine/task-tree.ts';
import { barkeeperTail, decider } from '../engine/typed-by.ts';
import { utcMinute } from '../engine/wall-clock.ts';
import { windDownLine } from '../engine/wind-down.ts';
import { firstLineOf, messageOf } from '../platform/errors.ts';
import {
  type OrderRef,
  reviewName,
  type StuckReason,
  type Surface,
  type Usage,
  type WaitCondition,
} from '../schemas/events.ts';
import { addUsage, number } from './brewer-report.ts';
import { columns } from './columns.ts';
import { numberedFindings } from './finding-lines.ts';
import { printable } from './printable.ts';
import { filesWanted } from './project-loader.ts';
import { withAge } from './relative-time.ts';

const waitingFor = (on: WaitCondition): string => {
  switch (on.kind) {
    case 'merge':
      return `the merge of ${on.pullRequest}`;
    case 'release':
      return `${on.package} ${on.minVersion} or later in ${on.repo}`;
    case 'sibling':
      return `batch ${on.batchId}`;
    default: {
      const unhandled: never = on;
      throw new Error(`Unhandled wait ${JSON.stringify(unhandled)}`);
    }
  }
};

/**
 * A time that began something, as the terminal says it: its UTC minute, then how long ago it was
 * when `now` is given. The status comment has the minute alone.
 */
const sinceText = (iso: string, now?: Date): string =>
  now === undefined ? utcMinute(iso) : withAge(iso, now);

export const stuckOn = (reason: StuckReason, called: string, batch: Batch, now?: Date): string => {
  const { repo, issue } = batch;
  switch (reason.kind) {
    case 'needs_input': {
      const { length } = reason.questions;
      const shown = verdictAt(reason);
      if (shown !== undefined) {
        return `needs input at ${reason.stepId}: the check says ${shown.verdict}; close the report or brew it anyway`;
      }
      return `needs input at ${reason.stepId}: the brewer asked ${length} ${length === 1 ? 'question' : 'questions'}`;
    }
    case 'blocked':
      if (reason.blockerKind === 'unchanged') {
        // The reason leads the line, so no control character of it may act on the terminal.
        const why = reason.summary.replace(/[\s\p{Cc}]+/gu, ' ').trim();
        return `stopped at ${reason.stepId}: nothing to change: ${why}`;
      }
      return `blocked at ${reason.stepId} (${reason.blockerKind}): ${reason.summary}`;
    case 'attempts_exhausted':
      return `attempts exhausted at ${reason.stepId} after ${reason.attempts}: ${plainReason(reason.lastReason)}`;
    case 'deadline_passed':
      return `deadline passed at ${reason.stepId} (${utcMinute(reason.deadlineAt)}): the attempt did not finish in time`;
    case 'waiting_for_session':
      return `waiting for a session at ${reason.stepId}: ${sessionCommand(called)} opens it in a terminal`;
    case 'failing':
      return `failing at ${reason.stepId} in ${reason.pass} since ${sinceText(reason.since, now)}: ${reason.summary}`;
    case 'stalled':
      return `stalled at ${reason.stepId} since ${sinceText(reason.lastProgressAt, now)}: no line came from the brewer in that time`;
    case 'routing':
      return `not routed by ${utcMinute(reason.deadlineAt)}: no recipe was chosen in time`;
    case 'pull_request_failed': {
      const after = `at ${reason.stepId} after ${reason.rounds} ${reason.rounds === 1 ? 'round' : 'rounds'}`;
      // The failed checks lead, so the one line's cut keeps them.
      if (reason.cause === undefined) {
        const checks = reason.failed.map(({ name, conclusion }) => `${name} (${conclusion})`);
        const rest = reason.more > 0 ? [`and ${reason.more} more`] : [];
        return `${[...checks, ...rest].join(', ')} failed for ${reason.pullRequest} on ${reason.head}, ${after}`;
      }
      if (reason.cause.kind === 'rerun') {
        return `${reason.pullRequest} failed again on ${reason.head} when its checks ran again ${after}`;
      }
      if (reason.cause.kind === 'no_rerun') {
        return `${reason.pullRequest} failed its checks on ${reason.head} ${after}, and a failed check has no Actions run to run again`;
      }
      if (reason.cause.kind === 'no_runner') {
        return `${reason.pullRequest} never ran the tests of its checks on ${reason.head}, not even when they ran again ${after}`;
      }
      if (reason.cause.kind === 'conflict') {
        const { branch, tip, files } = reason.cause;
        return `${reason.pullRequest} conflicts with ${branch} at ${tip} in ${files.join(', ')}, ${after}`;
      }
      if (reason.cause.kind === 'review') {
        const { reviews, more } = reason.cause;
        const asked = reviews.map(({ id, by, via }) => `${reviewName(id)} by ${decider(by, via)}`);
        const rest = more > 0 ? [`and ${more} more`] : [];
        return `${reason.pullRequest} got changes asked for on ${reason.head} ${after}: ${[...asked, ...rest].join(', ')}`;
      }
      const { branch, tip, check } = reason.cause;
      return `${reason.pullRequest} fails its checks on the merged tree with ${branch} at ${tip}: ${check}, ${after}`;
    }
    case 'plan_review':
      // A human gate waits for a go, with no plan.
      if (atGate(batch, reason)) return `${reason.stepId} waits for your go`;
      return `the ${reviewedAt(batch, reason)} of ${reason.stepId} #${reason.attempt} is ready for your review`;
    case 'stopped':
      return `stopped at ${reason.stepId}${byName(reason.by)}${reason.why === undefined ? '' : `: ${reason.why}`}`;
    case 'order_changed':
      return `the order changed at ${reason.stepId}: ${repo ?? ''}#${issue} changed after its approval: ${changesText(reason)}`;
    case 'head_moved':
      return `the head of ${repo ?? ''}#${issue} moved at ${reason.stepId} after its approval: ${shortSha(reason.approved)} was approved, ${shortSha(reason.now)} is there now`;
    case 'sanitize':
      return reason.cleaning === undefined
        ? `the issue holds what looks like a secret at ${reason.stepId}: ${repo ?? ''}#${issue}: ${secretLines(reason).join('; ')}. ${SECRET_TO_DO}`
        : `the issue held text aimed at an AI agent at ${reason.stepId}: ${repo ?? ''}#${issue}: ${cleanedWhat(reason.cleaning)}`;
    case 'proof_changed':
      return `the proof ${reason.stepId} #${reason.attempt} is held: ${reason.repo}#${reason.issue} changed after its approval: ${changesText(reason)}`;
    // What the scan found, never the text.
    case 'push_refused':
      return `the push of ${shortSha(reason.commit)} at ${reason.stepId} was refused: ${refusedLines(reason).join('; ')}`;
    case 'guest_brief':
      return `the guest tasting ended at ${reason.stepId}: its brief waits for your say whether it is posted on ${repo ?? ''}#${issue}`;
    // Every broken file, named: a repository's own paths, so kept on the one line and printable.
    case 'broken_project':
      return `broken files of ${reason.repo}: ${oneLine(printable(brokenNames(reason).join(', ')))}`;
    default: {
      const unhandled: never = reason;
      throw new Error(`Unhandled stuck reason ${JSON.stringify(unhandled)}`);
    }
  }
};

/** How long the sentence of a Stuck batch's one line is, its ellipsis included. */
const ONE_LINE_LONGEST = 120;

/** The name a `by` of a command typed with `--as <name>` ends with: it reads `<user> as <name>`. */
const typedAs = (by: string): string | undefined => {
  const as = by.lastIndexOf(' as ');
  return as < 0 ? undefined : by.slice(as + ' as '.length);
};

/**
 * Who typed a command, as a line ends: ` by <name>` for a command typed with `--as <name>`, and
 * nothing without it, since a Brewery has one user. Never the user, never the surface. The
 * Barkeeper's commands are another's than the user's own, so their lines say so.
 */
export const byName = (by: string, via?: Surface): string => {
  const barkeepers = barkeeperTail(by, via);
  if (barkeepers !== undefined) return barkeepers;
  const name = typedAs(by);
  return name === undefined ? '' : ` by ${name}`;
};

/** `plan approved by ada`, as the lines of a signed-off plan start. */
const planApproved = ({ by, via }: Approval): string => `plan approved${byName(by, via)}`;

/**
 * A text on one line, cut at `ONE_LINE_LONGEST` code points with its ellipsis, never inside a
 * character outside the BMP.
 */
export const cutOneLine = (text: string): string => {
  const flat = oneLine(text);
  const characters = Array.from(flat);
  return characters.length <= ONE_LINE_LONGEST
    ? flat
    : `${characters
        .slice(0, ONE_LINE_LONGEST - 1)
        .join('')
        .trimEnd()}…`;
};

/**
 * Whether no earlier stop in `state` has the fingerprint of `stop`, a stop of `batch`: an earlier stop
 * is one of another batch or one of `batch` with a lower order, never `stop` itself.
 */
export const isNewKind = (state: State, batch: Batch, stop: Stop): boolean =>
  ![...state.batches.values()].some((each) =>
    (each.stops ?? []).some(
      (earlier) =>
        earlier.fingerprint === stop.fingerprint &&
        (each.id !== batch.id || earlier.order < stop.order),
    ),
  );

/**
 * `line` with `new kind: ` before it when the stop that holds `batch` Stuck is of a kind never seen
 * (docs/design/humans/states.md); a batch with no recorded stop gets none.
 */
export const markNewKind = (state: State, batch: Batch, line: string): string => {
  const stop = batch.stops?.at(-1);
  return stop !== undefined && isNewKind(state, batch, stop) ? `new kind: ${line}` : line;
};

/**
 * The one line a Stuck batch gets where its full text does not fit: the sentence of
 * what happened, cut as `cutOneLine` cuts it, then where the rest is.
 */
export const stuckOneLine = (sentence: string): string => `${cutOneLine(sentence)} (foedrum stuck)`;

/** What a check that waits for a slot under the Brewery's cap says. */
const CHECK_SLOT = 'waits for a check slot';

/** The Brewery's cap on check steps, with the state its slots are counted in. */
interface SlotsIn {
  state: State;
  slots: CheckSlots;
}

// The attempts of each step that are still under way; an abandoned one never will be.
const underWay = (batch: Batch, checks?: SlotsIn): string[] =>
  [...batch.steps.values()].flatMap((step) =>
    attemptsUnderWay(step).map(({ attempt, phase }) => {
      const ref = { batchId: batch.id, stepId: step.id, attempt };
      if (
        checks !== undefined &&
        phase === 'scheduled' &&
        checks.slots.isCheck(batch, step.id, attempt, checks.state) &&
        waitsForSlot(checks.state, checks.slots, ref, checks.slots.starts)
      ) {
        return `${step.id} #${attempt} ${slotWait(checks)}`;
      }
      return `${step.id} #${attempt} ${phase}`;
    }),
  );

/** What the cap foedrum.jsonc names now, `nextCap`, does: serve takes it at its next tick. */
const takesEffect = (nextCap: number | 'none'): string =>
  `${nextCap === 'none' ? 'no checkConcurrency' : `checkConcurrency ${nextCap}`} takes effect at serve's next tick`;

/**
 * What a check that waits for a slot says, and how many hold one; the cap foedrum.jsonc names now
 * when the serve that runs counts under another.
 */
const slotWait = ({ state, slots }: SlotsIn): string => {
  const next = slots.nextCap === undefined ? '' : `; ${takesEffect(slots.nextCap)}`;
  return `${CHECK_SLOT} (${runningChecks(state, slots)} of ${slots.cap} running${next})`;
};

/**
 * The line that says the serve that runs counts no cap, where foedrum.jsonc names one now: no check
 * waits under a serve that has none, so no waiting check can say it.
 */
export const uncappedLine = (slots: CheckSlots | undefined): string | undefined =>
  slots?.cap === Number.POSITIVE_INFINITY && slots.nextCap !== undefined
    ? `serve runs with no checkConcurrency; ${takesEffect(slots.nextCap)}`
    : undefined;

/** The line of a batch whose pull request's merged tree waits for a check slot. */
const mergedTreeWait = (state: State, batch: Batch, slots?: CheckSlots): string[] =>
  slots !== undefined && waitsForSlot(state, slots, mergedTreeRef(batch.id), slots.starts)
    ? [`merged-tree check ${slotWait({ state, slots })}`]
    : [];

/** The recipes, or none when they cannot be read. */
const loadedRecipes = (recipes?: () => Recipes): Recipes | undefined => {
  try {
    return recipes?.();
  } catch {
    return undefined;
  }
};

/** `recipes` loaded once for the rows of one listing: each load reads the Brewery's files. */
const loadedOnce = (recipes?: () => Recipes): (() => Recipes) | undefined => {
  let loaded: Recipes | undefined;
  return (
    recipes &&
    (() => {
      loaded ??= recipes();
      return loaded;
    })
  );
};

/**
 * `recipeHasWayBack` for the recipe of `batch`. With no recipes to ask it has, as every default
 * recipe does.
 */
const hasWayBack = (batch: Batch, recipes?: () => Recipes): boolean => {
  const loaded = loadedRecipes(recipes);
  if (loaded === undefined || batch.recipe === undefined) return true;
  return recipeHasWayBack(loaded, batch.recipe.name);
};

/**
 * The line of a batch on tap whose fix round a pause holds, with the command that lifts it
 * (docs/design/humans/pause.md).
 */
const fixWait = (state: State, batch: Batch, recipes?: () => Recipes): string[] => {
  if (!fixRoundPaused(state, batch) || !hasWayBack(batch, recipes)) return [];
  // `continue` takes an order: a sub-order's batch is held by its order's pause, and under a pause
  // of all no single order is continued.
  const order = batch.repo === undefined ? state.subOrders.get(batch.issue)?.order : undefined;
  const own = order === undefined ? saidAs(state, batch) : `#${order}`;
  const lifted = state.pauses.all === undefined ? own : '--all';
  const winding = state.windDown === undefined ? '' : ' at the next serve';
  return [`fix round waits: paused, \`foedrum continue ${lifted}\` lets it run${winding}`];
};

/**
 * The line of a batch that waits because its repository's files could not be read. Its words are
 * not the limit lines' `cannot be read: `, which `foedrum status` says once for a commit.
 */
const filesWait = (
  state: State,
  batch: Batch,
  recipes?: () => Recipes,
  repositories: Repositories = [],
): string[] => {
  // A failed read is kept by commit, which a done batch may share with an open one.
  if (isFinished(state, batch)) return [];
  const loaded = loadedRecipes(recipes);
  const counts = (repo: string): boolean => loaded?.projectFiles?.(repo) === true;
  const own = filesWanted(state, batch, repositories, counts);
  if (own === undefined) return [];
  const why = loaded?.unreadOwn?.(own.repo, own.commit);
  return why === undefined
    ? []
    : [`waits: its files at ${own.commit} cannot be read (${oneLine(printable(why))})`];
};

/** A batch's lane, and what it is doing or waiting for there ('' when nothing). */
export const describeLane = (
  batch: Batch,
  /** How its lines name its work (`calledAs`). */
  called: string,
  /** The time its `since` counts from, as `(4 min)` after it. */
  now?: Date,
  /** The Brewery's cap on check steps, whose waiting checks it names. */
  checks?: SlotsIn,
): { lane: string; detail: string } => {
  const { lane } = batch;
  switch (lane.kind) {
    case 'ordered':
      return { lane: 'ordered', detail: `to be routed by ${utcMinute(lane.routeBy)}` };
    case 'brewing':
      return { lane: 'brewing', detail: underWay(batch, checks).join(', ') || 'between steps' };
    case 'conditioning':
      return {
        lane: 'conditioning',
        detail: `waiting for ${waitingFor(lane.on)}; reminder ${utcMinute(lane.remindAt)}`,
      };
    case 'stuck':
      return {
        lane: 'stuck',
        detail: `${stuckOn(lane.reason, called, batch, now)}; reminder ${utcMinute(lane.remindAt)}`,
      };
    case 'on_tap': {
      // A plan a person signed off is on tap with no pull request.
      const approval = planApproval(batch);
      const approved = approval === undefined ? [] : [planApproved(approval)];
      return { lane: 'on tap', detail: [...followedPullRequests(batch), ...approved].join(' ') };
    }
    case 'cancelled':
      return { lane: 'cancelled', detail: byName(lane.by, lane.via).trimStart() };
    default: {
      const unhandled: never = lane;
      throw new Error(`Unhandled lane ${JSON.stringify(unhandled)}`);
    }
  }
};

/** How an on-tap batch ended, in `foedrum status`'s words. */
const doneText = (how: DoneHow): string => {
  switch (how.kind) {
    case 'pull_requests':
      return [
        ...(how.merged.length === 0 ? [] : [`merged: ${how.merged.join(' ')}`]),
        ...(how.closed.length === 0 ? [] : [`closed without merging: ${how.closed.join(' ')}`]),
      ].join('; ');
    case 'sub_orders':
      return subOrdersDoneWords(how.dropped);
    case 'no_pull_request':
      return 'no pull request';
    case 'cancelled':
      return `cancelled${byName(how.by, how.via)}`;
    case 'closed':
      return `closed the report with the verdict ${how.verdict}${byName(how.by, how.via)}`;
    default:
      return how satisfies never;
  }
};

/**
 * A batch's state in words: `detail` as `foedrum status` writes it, and the same split for the
 * watch board: `short`, what it does or waits for in a few words, and `message`, the rest, such as
 * a Stuck batch's one line.
 */
export interface DescribedState {
  state: string;
  detail: string;
  short: string;
  message: string;
}

/** A detail whose few words end at its first `; `, such as a wait before its reminder. */
const only = (state: string, detail: string): DescribedState => {
  const [short = '', ...rest] = detail.split('; ');
  return { state, detail, short, message: rest.join('; ') };
};

/** `plan approved by ada, waits for web#12`, while the approved plan of `batch` waits for an issue. */
const waitingPlan = (state: State, batch: Batch): string | undefined => {
  const approval = planApproval(batch);
  const waits = planWaits(state, batch);
  return approval === undefined || waits.length === 0
    ? undefined
    : `${planApproved(approval)}, ${waitsFor(waits)}`;
};

/**
 * A batch's state, and what it does, waits for, or how it ended, as `foedrum status`
 * and `foedrum stuck` say it ('' when nothing).
 */
export const describeState = (
  state: State,
  batch: Batch,
  /** The time its `since` counts from, as `(4 min)` after it. */
  at?: Date,
  /** The Brewery's cap on check steps, whose waiting checks it names. */
  slots?: CheckSlots,
  /** The Brewery's recipes, which say whether a fix round can start at all. */
  recipes?: () => Recipes,
  repositories?: Repositories,
): DescribedState => {
  // The recipes as this batch asks them.
  const bound = recipes && (() => recipesFor(recipes(), state, batch.id, repositories));
  const rows = batchRows(state, batch);
  const now = batchState(batch, rows);
  const words = stateWords[now.kind];
  const { lane } = batch;
  switch (now.kind) {
    case 'ready': {
      const waiting =
        slots === undefined
          ? []
          : underWay(batch, { state, slots }).filter((line) => line.includes(CHECK_SLOT));
      return only(words, waiting.length === 0 ? readyWords(batch) : waiting.join(', '));
    }
    case 'running':
    case 'queued': {
      // A split order runs while its sub-orders brew.
      const numbers = now.kind === 'running' ? (now.subOrders ?? []) : [];
      const asker = waitsForAsker(state, batch.id, repositories);
      if (asker !== undefined) {
        const held = `waits for batch ${asker.id}, which asks about the broken files of its repository`;
        return only(words, held);
      }
      if (lane.kind !== 'on_tap') {
        const checks = slots === undefined ? undefined : { state, slots };
        return only(words, describeLane(batch, calledAs(state, batch), at, checks).detail);
      }
      const named = numbers.length === 0 ? '' : ` (${issueNumbers(numbers)})`;
      const brew = `the sub-orders brew${named}`;
      const approval = planApproval(batch);
      if (approval?.blockedBy === undefined) return only(words, brew);
      const subOrders = named === '' ? '' : `, sub-orders${named}`;
      const waiting = waitingPlan(state, batch);
      return only(
        words,
        waiting === undefined ? `${brew}, ${planApproved(approval)}` : `${waiting}${subOrders}`,
      );
    }
    case 'waiting': {
      const what = waitingWords(now.for, (login) => typedAs(login) ?? login);
      if (lane.kind === 'stuck') {
        // What happened in one line that points to the rest, with no reminder. Broken files are
        // never cut away: each is named.
        const sentence = stuckOn(lane.reason, calledAs(state, batch), batch, at);
        const message =
          lane.reason.kind === 'broken_project'
            ? `${sentence} (foedrum stuck)`
            : stuckOneLine(sentence);
        return {
          state: words,
          detail: `${what}: ${message}`,
          short: what,
          message: markNewKind(state, batch, message),
        };
      }
      // The ones still open first, then how each other one ended.
      if (now.for.kind === 'merge' && lane.kind === 'on_tap') {
        const ends = batch.pullRequestEnds ?? {};
        const followed = followedPullRequests(batch);
        const ended = doneText({
          kind: 'pull_requests',
          merged: followed.filter((url) => ends[url] === 'merged'),
          closed: followed.filter((url) => ends[url] === 'closed'),
        });
        const unready = mergeWaits(state, batch, loadedRecipes(bound));
        const on = unreadyOnTap(batch, unready);
        const asks = on === undefined ? what : unreadyWords[on];
        // Each one that waits for another says for which.
        const after = awaitingOf(batch, String);
        const awaiting = now.for.pullRequests.flatMap((url) => {
          const waiting = after.get(url);
          return waiting === undefined ? [] : [`${url} ${waiting}`];
        });
        const rest = now.for.pullRequests.filter((url) => !after.has(url));
        // Beside one to merge, one that is not ready is named apart.
        const held = on === undefined ? rest.filter((url) => unready.has(url)) : [];
        const open = rest.filter((url) => !held.includes(url)).join(' ');
        const notYet = held.length === 0 ? '' : `not ready to merge yet: ${held.join(' ')}`;
        const waits = [...fixWait(state, batch, bound), ...mergedTreeWait(state, batch, slots)];
        const message = [open, ...awaiting, notYet, ended, ...waits]
          .filter((part) => part !== '')
          .join('; ');
        return {
          state: words,
          detail: `${asks}: ${message}`,
          short: asks,
          message,
        };
      }
      if (now.for.kind === 'open_order') {
        const open = `${what} (${issueNumbers(now.for.subOrders)})`;
        const waiting = waitingPlan(state, batch);
        return only(words, waiting === undefined ? open : `${open}; ${waiting}`);
      }
      return only(words, what);
    }
    case 'done':
      return only(words, doneText(now.how));
    default:
      return now satisfies never;
  }
};

/**
 * Who paused a batch, by the name it was typed for when there is one, and why, and when what still
 * runs is stopped. Who it was ends the line of the Barkeeper's pause.
 */
export const pauseLine = ({ by, via, why, stopAt }: Pause): string => {
  const stops = stopAt === undefined ? [] : [`what still runs is stopped at ${stopAtText(stopAt)}`];
  const barkeepers = barkeeperTail(by, via);
  if (barkeepers === undefined) {
    const said = `by ${typedAs(by) ?? by}${why === undefined ? '' : `: ${why}`}`;
    return [said, ...stops].join('; ');
  }
  const reason = why === undefined ? [] : [`why: ${why}`];
  return [...reason, ...stops, barkeepers.trimStart()].join('; ');
};

/** The issue a batch brews: `#<n>` in the Brewery, `<owner>/<name>#<n>` in a target repository. */
export const issueOf = (batch: Batch): string => `${batch.repo ?? ''}#${batch.issue}`;

/** A batch's mark as it reads. */
const failingText = ({ pass, since, summary }: Failing, now?: Date): string =>
  `failing in ${pass} since ${sinceText(since, now)}: ${summary}`;

/** A batch's mark, but on a batch whose Stuck reason says it already. */
export const failingParts = ({ failing, lane }: Batch, now?: Date): string[] =>
  failing === undefined || stuckOnFailing(lane) ? [] : [failingText(failing, now)];

/**
 * What a batch's line says when its rendering throws: the message on its one line, and
 * the mark whatever the lane, since its reason cannot say it now.
 */
export const unreadable = ({ failing }: Batch, error: unknown, now?: Date): string =>
  [
    `cannot be read: ${firstLineOf(messageOf(error))}`,
    ...(failing === undefined ? [] : [failingText(failing, now)]),
  ].join('; ');

/**
 * A batch's cells in `foedrum status`: its id, order, lane, and what it does, with the owner of an
 * `interactive` driver that holds it and what its attempts took.
 */
export const statusRow = (
  state: State,
  batch: Batch,
  interactive: ReadonlyMap<string, string> = new Map(),
  /** The time its `since` counts from, as `(4 min)` after it. */
  at?: Date,
  /** The Brewery's cap on check steps, whose waiting checks it names. */
  slots?: CheckSlots,
  /** The Brewery's recipes, which say whether a fix round can start at all. */
  recipes?: () => Recipes,
  repositories?: Repositories,
): string[] => {
  const failing = failingParts(batch, at);
  // A batch whose rendering throws is still shown, with its mark, and the board goes on.
  try {
    const { state: now, detail } = describeState(state, batch, at, slots, recipes, repositories);
    const pause = shownPause(state, batch);
    const paused = pause === undefined ? [] : [`paused ${pauseLine(pause)}`];
    const owner = interactive.get(batch.id);
    const by = owner === undefined ? [] : [`brewed interactively by ${owner}`];
    // What its attempts took, summed and named the batch's, apart from its current step, in
    // ASCII: a pipe on Windows decodes the output with its code page.
    const parts = totalParts(batch, at);
    const total = parts.length === 0 ? [] : [`batch total: ${parts.join(' / ')}`];
    // A findings stop numbers its open findings and says the line to type.
    const open = numberedFindings(state, batch);
    // A scope that waits for its review lists its points.
    const points = scopeLines(batch, knownCommits(state, batch.id));
    return [
      batch.id,
      orderName(state, batch),
      now,
      [
        detail,
        ...points,
        ...open,
        ...failing,
        ...filesWait(state, batch, recipes, repositories),
        ...paused,
        ...by,
        ...total,
      ]
        .filter((part) => part !== '')
        .join('; '),
    ];
  } catch (error) {
    return [batch.id, issueOf(batch), batch.lane.kind, unreadable(batch, error, at)];
  }
};

/**
 * A batch on the watch board: its state, what it does in a few words and what its
 * attempts took, as cells, and the rest of what `foedrum status` says of it as a line of its own.
 */
export const boardRow = (
  state: State,
  batch: Batch,
  at: Date,
  /** The Brewery's cap on check steps, whose waiting checks it names. */
  slots?: CheckSlots,
  /** The Brewery's recipes, which say whether a fix round can start at all. */
  recipes?: () => Recipes,
  repositories?: Repositories,
): { cells: [string, string, string]; message: string; paused?: string } => {
  const failing = failingParts(batch, at);
  // A batch whose rendering throws is still shown, with its mark, and the board goes on.
  try {
    const described = describeState(state, batch, at, slots, recipes, repositories);
    const { state: now, short, message } = described;
    const pause = shownPause(state, batch);
    // A findings stop numbers its open findings and says the line to type, as the status row does.
    const open = numberedFindings(state, batch);
    const points = scopeLines(batch, knownCommits(state, batch.id));
    const rest = [message, ...points, ...open, ...failing].filter((part) => part !== '').join('; ');
    // The total short, without its splits, so the columns stay in view. The pause goes on a line
    // of its own, so a long Stuck reason never cuts it off.
    return {
      cells: [now, short, totalParts(batch, at, true).join(' / ')],
      message: rest,
      ...(pause === undefined ? {} : { paused: `paused ${pauseLine(pause)}` }),
    };
  } catch (error) {
    return { cells: [batch.lane.kind, '', ''], message: unreadable(batch, error, at) };
  }
};

/**
 * Whether a batch is done. A batch with a failing mark is not: `foedrum status` is where that mark
 * shows when the status comment cannot carry it. One whose state cannot be read is not known to be.
 */
export const isFinished = (state: State, batch: Batch): boolean => {
  if (batch.failing !== undefined) return false;
  try {
    return batchState(batch, batchRows(state, batch)).kind === 'done';
  } catch {
    return false;
  }
};

/**
 * What `foedrum status` prints: one line per open batch, in the order they were ordered, with the
 * owner of an `interactive` driver that holds it, and under them how many batches finished, then
 * the `kept` lines of the task-tree branches the cleanup keeps; above the board, the `held` lines
 * of the limits that hold.
 */
export const formatStatus = (
  state: State,
  kept: readonly string[] = [],
  interactive: ReadonlyMap<string, string> = new Map(),
  held: readonly string[] = [],
  /** The time a `since` is counted from, as `(4 min)` after it. */
  now?: Date,
  /** The open-order limit a continued order waits for a slot under, which a wind-down does not wait for. */
  openOrders?: number,
  /** The Brewery's cap on check steps, whose waiting checks it names. */
  slots?: CheckSlots,
  /** `--all`: every batch, the finished ones too, and no line that counts them. */
  all?: boolean,
  /** The Brewery's recipes, which say whether a fix round can start at all. */
  recipes?: () => Recipes,
  repositories?: Repositories,
): string => {
  const every = [...state.batches.values()];
  const batches = all === true ? every : every.filter((batch) => !isFinished(state, batch));
  const finished = every.length - batches.length;
  // Above the board: a wind-down, then each limit that holds what the intake starts.
  const winding = windDownLine(state, openOrders);
  const lines = [...(winding === undefined ? [] : [winding]), ...held];
  const window = lines.length === 0 ? [] : [...lines, ''];
  if (every.length === 0) return `${[...window, 'No batches.'].join('\n')}\n`;
  const loaded = loadedOnce(recipes);
  const board =
    batches.length === 0
      ? ['No open batches.']
      : [
          counted(batches.length, 'batch', 'batches'),
          '',
          ...columns(
            batches.map((batch) =>
              statusRow(state, batch, interactive, now, slots, loaded, repositories),
            ),
          ),
        ];
  const hidden =
    finished === 0
      ? []
      : ['', `${counted(finished, 'finished batch', 'finished batches')} (foedrum status --all)`];
  const after = kept.length === 0 ? [] : ['', ...kept];
  return `${[...window, ...board, ...hidden, ...after].join('\n')}\n`;
};

/**
 * The batches of `order`, in the order they were ordered: its own and its sub-orders'. A Brewery
 * issue with no batch of its own is the order of the claimed issue it names. Sub-orders never plan
 * again, so one level holds them all.
 */
export const orderBatches = (state: State, order: OrderRef): Batch[] => {
  const all = [...state.batches.values()];
  const of = ({ issue, repo }: OrderRef) =>
    all.filter(
      (batch) =>
        batch.issue === issue &&
        (repo === undefined
          ? batch.repo === undefined
          : batch.repo !== undefined && sameRepo(batch.repo, repo)),
    );
  let own = of(order);
  if (own.length === 0 && order.repo === undefined) {
    const claimed = claimOfOrder(state, order.issue);
    // Only the claimed issue's batches whose order this Brewery issue is, not an earlier or a
    // later one's; its sub-orders' follow, kept under the Brewery issue's number.
    if (claimed !== undefined) {
      own = of(claimed).filter(({ id }) => claimOrderOf(state, id).issue === order.issue);
    }
  }
  if (order.repo !== undefined) return own;
  // Every sub-order it ever had, also one a later breakdown cancelled: its tokens were spent.
  const subOrders = [...state.subOrders.values()].filter((sub) => sub.order === order.issue);
  const ids = new Set([...own.map(({ id }) => id), ...subOrders.flatMap((sub) => sub.batchIds)]);
  return all.filter(({ id }) => ids.has(id));
};

/**
 * The usage of `batches`' attempts, split by the recipe each was scheduled under: a `mash`
 * recipe's is planning, any other's brewing; an attempt that reported none adds nothing.
 */
const orderTokens = (state: State, batches: readonly Batch[]) => {
  const none = (): Usage => ({
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  });
  const tokens = { planning: none(), brewing: none() };
  for (const batch of batches) {
    for (const step of batch.steps.values()) {
      for (const attempt of step.attempts.values()) {
        if (attempt.phase !== 'finished') continue;
        const ref = { batchId: batch.id, stepId: step.id, attempt: attempt.attempt };
        const planning = attemptRecipeTypeOf(state, ref) === 'mash';
        addUsage(planning ? tokens.planning : tokens.brewing, attempt.usage);
      }
    }
  }
  return tokens;
};

/** `3,675 tokens (310 input, 65 output, 3,000 cache read, 300 cache write)`, or none reported. */
const usageText = (usage: Usage): string => {
  const { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens } = usage;
  const total = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;
  if (total === 0) return 'none reported';
  return `${number(total)} tokens (${number(inputTokens)} input, ${number(outputTokens)} output, ${number(cacheReadTokens)} cache read, ${number(cacheWriteTokens)} cache write)`;
};

/**
 * The sub-orders a person recorded merged or dropped, of each order one of `batches` brews, one
 * line each: a sub-order with no batch of its own has no row on the board to say it.
 */
const mergedByHandLines = (state: State, batches: readonly Batch[]): string[] => {
  const ids = new Set(batches.map(({ id }) => id));
  const orders = [...state.orders.values()].filter(({ batchIds }) =>
    batchIds.some((id) => ids.has(id)),
  );
  return orders.flatMap(({ subOrders }) =>
    subOrders.flatMap((issue) => {
      const dropped = state.subOrders.get(issue)?.dropped;
      if (dropped !== undefined) {
        return [`#${issue} dropped: ${dropped.reason} (${byHandText(dropped)})`];
      }
      const merged = state.subOrders.get(issue)?.merged;
      if (merged === undefined) return [];
      return [`#${issue} merged by hand: ${merged.pullRequest} (${byHandText(merged)})`];
    }),
  );
};

/**
 * What `foedrum status <order>` prints: the board of the order's `batches`, then what its planning
 * and its brewing took, never a cost.
 */
export const formatOrderStatus = (
  state: State,
  batches: readonly Batch[],
  interactive: ReadonlyMap<string, string>,
  /** The Brewery's recipes, which say whether a fix round can start at all. */
  recipes?: () => Recipes,
  /** The time a `since` is counted from, as `(4 min)` after it. */
  now?: Date,
  /** The Brewery's cap on check steps, whose waiting checks it names. */
  slots?: CheckSlots,
  repositories?: Repositories,
): string => {
  const loaded = loadedOnce(recipes);
  const rows = batches.map((batch) =>
    statusRow(state, batch, interactive, now, slots, loaded, repositories),
  );
  const count = `${batches.length} ${batches.length === 1 ? 'batch' : 'batches'}`;
  const { planning, brewing } = orderTokens(state, batches);
  const byHand = mergedByHandLines(state, batches);
  return `${[
    count,
    '',
    ...columns(rows),
    '',
    ...(byHand.length === 0 ? [] : [...byHand, '']),
    `planning: ${usageText(planning)}`,
    `brewing: ${usageText(brewing)}`,
  ].join('\n')}\n`;
};
