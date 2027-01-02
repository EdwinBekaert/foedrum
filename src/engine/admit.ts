// The guard before append: refuses events the fold would throw on, and the lifecycle and bottling
// rules the fold leaves out (docs/design/engine/lifecycle.md). Pure: no clock or I/O.

import { Event, type StuckReason } from '../schemas/events.ts';
import { z } from '../schemas/zod.ts';
import { followedPullRequests } from './approved-plan.ts';
import { calledAs } from './claim-orders.ts';
import {
  type Batch,
  fold,
  InvalidLogError,
  type Lane,
  latestAttempt,
  type State,
  sameHeadChecks,
} from './fold.ts';
import { waitRefusal } from './merge-after.ts';
import { sameReviews } from './pr-reviews.ts';
import { digestOf, openedPullRequest } from './pull-request.ts';
import { claimedPullRequestsOf } from './pull-request-claims.ts';
import { mergedWhileStuck, sentBackFrom } from './pull-request-fix.ts';
import { scopeAt } from './scope-review.ts';
import { whyNoAnswer } from './stuck-text.ts';

/** What the command layer appends, or why it refuses. */
export type Decision =
  | { kind: 'accepted'; events: readonly Event[] }
  /** `record`: what the command log appends of the refusal all the same. */
  | { kind: 'refused'; reason: string; record?: Extract<Event, { type: 'command.refused' }> };

/**
 * Accepts `events` when each one, folded onto `state` and the events before it, is valid and
 * allowed in its batch's lane; otherwise refuses all of them, naming the first refused event.
 */
export function admit(state: State, events: readonly Event[]): Decision {
  let current = state;
  for (const [index, event] of events.entries()) {
    const checked = check(current, event);
    if (checked.kind === 'refused') {
      return { kind: 'refused', reason: `event ${index} (${event.type}): ${checked.reason}` };
    }
    current = checked.state;
  }
  return { kind: 'accepted', events };
}

/** Checks one event against `state`: the state it leads to, or why it is refused. */
export function check(
  state: State,
  event: Event,
): { kind: 'admitted'; state: State } | { kind: 'refused'; reason: string } {
  const parsed = Event.safeParse(event);
  if (!parsed.success) return { kind: 'refused', reason: z.prettifyError(parsed.error) };
  // The lifecycle rules first: "batch b1 is ordered" says more than "step plan was never scheduled".
  const reason = rule(state, event);
  if (reason !== undefined) return { kind: 'refused', reason };
  try {
    return { kind: 'admitted', state: fold([event], state) };
  } catch (error) {
    if (error instanceof InvalidLogError) return { kind: 'refused', reason: error.reason };
    throw error;
  }
}

/** Why `what` is refused in `batch`'s lane, or `undefined` when that lane is one of `allowed`. */
export function laneRefusal(
  batch: Batch,
  what: string,
  allowed: readonly Lane['kind'][],
): string | undefined {
  return allowed.includes(batch.lane.kind) ? undefined : notAllowed(batch, what, allowed);
}

/** Says that `what` needs `batch` in one of the `allowed` lanes. */
export function notAllowed(batch: Batch, what: string, allowed: readonly Lane['kind'][]): string {
  const list =
    allowed.length === 1
      ? allowed.join('')
      : `${allowed.slice(0, -1).join(', ')} or ${allowed.at(-1)}`;
  return `batch ${batch.id} is ${batch.lane.kind}; ${what} needs it ${list}`;
}

export const nonTerminal: readonly Lane['kind'][] = ['ordered', 'brewing', 'conditioning', 'stuck'];

/** Whether the fold holds `version` of `repo`, in any case. */
export const releaseRecorded = (state: State, repo: string, version: string): boolean =>
  state.releases.some(
    (release) => release.repo.toLowerCase() === repo.toLowerCase() && release.version === version,
  );

/** Why `event` is not allowed in `state`, beyond what the fold checks; `undefined` when it is. */
function rule(state: State, event: Event): string | undefined {
  switch (event.type) {
    case 'batch.ordered':
    case 'effect.applied':
      return undefined;
    case 'release.observed':
      // Once per version, so two writers record a release once.
      return releaseRecorded(state, event.repo, event.version)
        ? `the release ${event.version} of ${event.repo} is already recorded`
        : undefined;
    case 'system.mapped':
      // Once per base commit, so two writers record a repository's map once.
      return state.systemMap.get(event.repo.toLowerCase())?.commit === event.commit
        ? `the map of ${event.repo} at ${event.commit} is already recorded`
        : undefined;
    case 'batch.recipe_chosen':
      return lanes(state, event, ['ordered', 'conditioning', 'stuck']);
    case 'step.scheduled':
      // From on tap only back along the route of its open pull request.
      return sentBack(state, event)
        ? undefined
        : lanes(state, event, ['ordered', 'brewing', 'conditioning']);
    case 'step.skipped':
      return lanes(state, event, ['ordered', 'brewing', 'conditioning']);
    case 'step.started':
      return lanes(state, event, ['brewing']) ?? replacedOrAbandoned(state, event);
    case 'step.finished':
      return event.stopped === true
        ? stoppedEnd(state, event)
        : (lanes(state, event, ['brewing']) ?? replacedOrAbandoned(state, event));
    case 'input.received': {
      const refusal = lanes(state, event, ['stuck']);
      if (refusal !== undefined) return refusal;
      const { lane } = state.batches.get(event.batchId) ?? {};
      return lane?.kind === 'stuck' &&
        lane.reason.kind === 'needs_input' &&
        lane.reason.stepId === event.stepId
        ? undefined
        : `batch ${event.batchId} is not waiting for answers to step ${event.stepId}`;
    }
    case 'batch.stuck': {
      // Stuck on routing only before a recipe, and on a step only after one.
      const routing = event.reason.kind === 'routing';
      // A question about broken files comes in place of the choice of a recipe, so a batch may
      // wait for another when it asks. Stuck from on tap only on the checks of its pull request.
      const allowed: Lane['kind'][] = routing
        ? ['ordered', 'stuck']
        : event.reason.kind === 'broken_project'
          ? ['ordered', 'conditioning', 'stuck']
          : event.reason.kind === 'pull_request_failed'
            ? ['on_tap', 'stuck']
            : ['brewing', 'stuck'];
      return lanes(state, event, allowed) ?? stuckOn(state, event.batchId, routing);
    }
    case 'batch.resumed':
      return (
        lanes(state, event, ['stuck']) ??
        // A lauter is admitted by the lane's reason, as an approval is, not by the options the
        // lane recorded.
        (event.action === 'lauter'
          ? lauterable(state, event.batchId)
          : offered(state, event.batchId, event.action)) ??
        reordered(state, event)
      );
    case 'batch.approved':
      return lanes(state, event, ['stuck']) ?? approvable(state, event);
    case 'batch.rewound':
      return (
        lanes(state, event, ['stuck']) ??
        offered(state, event.batchId, 'rewind') ??
        rewindable(state, event)
      );
    case 'order.decomposed':
      return (
        (appliesApproval(state, event) ? undefined : lanes(state, event, nonTerminal)) ??
        keepsRepositories(state, event)
      );
    case 'batch.waiting':
      return lanes(state, event, ['ordered', 'conditioning']);
    case 'bottle.opened':
      return bottleable(state, event);
    case 'batch.on_tap': {
      // From Stuck only once the pull requests it was sent back from merged.
      const batch = state.batches.get(event.batchId);
      return batch !== undefined && mergedWhileStuck(batch).length > 0
        ? undefined
        : lanes(state, event, ['brewing']);
    }
    // Any lane, since a batch's reading can fail in any; once each.
    case 'batch.failing':
      return state.batches.get(event.batchId)?.failing === undefined
        ? undefined
        : `batch ${event.batchId} is already marked failing`;
    case 'batch.recovered': {
      const batch = state.batches.get(event.batchId);
      return batch === undefined || batch.failing !== undefined
        ? undefined
        : `batch ${event.batchId} carries no failing mark`;
    }
    case 'batch.taken_over':
    case 'batch.cancelled':
      return lanes(state, event, nonTerminal);
    case 'pull_request.ended':
      return endable(state, event);
    case 'pull_request.base_checked':
    case 'pull_request.base_check_slot':
      return checkable(state, event);
    case 'pull_request.pair_checked':
      return checkable(state, event) ?? unpaired(state, event);
    case 'pull_request.checks_pending':
    case 'pull_request.checks_finished':
      return checkable(state, event) ?? unrecorded(state, event);
    // The fold refuses a continue of what is not paused; a pause holds any order.
    case 'order.paused':
    case 'order.continued':
    case 'wind_down.started':
    case 'wind_down.ended':
    // decide refuses a rank of an order that left the queue.
    case 'order.ranked':
    // decide refuses a record of what is no sub-order, or merged or dropped already.
    case 'sub_order.merged':
    case 'sub_order.dropped':
    // A fact of a session already under way, which a retry needs whatever the lane; the fold takes
    // it for a started attempt only.
    case 'attempt.session':
    // decide records it with the step.finished that follows it, which has the lane rules.
    case 'attempt.read':
    // decide records it right after the step.scheduled it names, which has the lane rules.
    case 'proof.chosen':
    case 'proof.approved':
    // The fold refuses a grant of a right held and a revoke of one not held; a refused command
    // changes no batch, so any lane takes its record.
    case 'right.granted':
    case 'right.revoked':
    case 'command.refused':
    case 'barkeeper.decided':
    // decide takes a pick of a Stuck batch alone, and compares it in the command that ends the stop.
    case 'barkeeper.picked':
    case 'barkeeper.compared':
    case 'barkeeper.noted':
    case 'hand_step.added':
    case 'hand_step.done':
    case 'helper.ran':
    // decide records it with the events that left the order over, which have the lane rules.
    case 'order.ended':
    // The fold refuses a start or an end of a review that is not there; a batch may leave its lane
    // while one runs.
    case 'pull_request.review_started':
    case 'pull_request.review_ended':
    // How an awaited pull request stands says nothing of the batch's lane either.
    case 'pull_request.awaited_read':
    // Said of a recorded review, whatever became of its batch and its pull request since.
    case 'pull_request.problem_decided':
    case 'pull_request.missed':
      return undefined;
    case 'pull_request.verdict_given':
    case 'pull_request.review_asked':
      return openPullRequestOf(state, event);
    // Checked as the event is appended, so two commands at once close no circle.
    case 'pull_request.merge_after_set':
    case 'pull_request.merge_after_cleared': {
      const batch = state.batches.get(event.batchId);
      const clear = event.type === 'pull_request.merge_after_cleared';
      return openPullRequestOf(state, event) ?? (batch && waitRefusal(state, batch, event, clear));
    }
    case 'step.rescheduled':
      return lanes(state, event, ['brewing']);
    // A continue answers the question of a batch whose issue changed.
    case 'order.approved':
      return lanes(state, event, ['stuck']);
    // The scan records what passed before an attempt starts; a keep answers the stop of a scan.
    case 'order.checked':
      return lanes(state, event, ['brewing']);
    case 'order.kept':
      return lanes(state, event, ['stuck']);
    // An allow answers the question of a batch whose push was refused.
    case 'push.allowed':
      return lanes(state, event, ['stuck']);
    case 'pull_request.reviews_read':
      return checkable(state, event) ?? unreviewed(state, event);
    case 'pull_request.checks_rerun':
      return checkable(state, event);
    default: {
      const unhandled: never = event;
      throw new Error(`Unhandled event ${JSON.stringify(unhandled)}`);
    }
  }
}

/** A lane refusal for an event of a batch; a batch the log never ordered is the fold's to refuse. */
function lanes(
  state: State,
  event: Event & { batchId: string },
  allowed: readonly Lane['kind'][],
): string | undefined {
  const batch = state.batches.get(event.batchId);
  return batch && laneRefusal(batch, event.type, allowed);
}

/** Why a batch Stuck for a pilot's scope takes no lauter. */
export const noLauterOfScope = (batchId: string): string =>
  `batch ${batchId} waits for a review of a pilot's scope, which takes no lauter`;

/** Why a batch takes no lauter: it is Stuck for something other than its plan's review. */
function lauterable(state: State, batchId: string): string | undefined {
  const batch = state.batches.get(batchId);
  if (batch?.lane.kind !== 'stuck') return undefined;
  const { reason } = batch.lane;
  if (reason.kind !== 'plan_review') return noPlanToReview(batchId, reason.kind);
  return scopeAt(batch, reason) === undefined ? undefined : noLauterOfScope(batchId);
}

function offered(state: State, batchId: string, option: string): string | undefined {
  const batch = state.batches.get(batchId);
  if (batch?.lane.kind !== 'stuck') return undefined;
  if (batch.lane.options.some((offer) => offer === option)) return undefined;
  // A findings stop that lists only some of its findings says why, and what to type.
  return (
    (option === 'answer' ? whyNoAnswer(batch, calledAs(state, batch)) : undefined) ??
    `batch ${batchId} does not offer ${option}`
  );
}

/** Whether a Stuck batch is stuck on routing as `routing` says; other lanes pass. */
function stuckOn(state: State, batchId: string, routing: boolean): string | undefined {
  const lane = state.batches.get(batchId)?.lane;
  if (lane?.kind !== 'stuck' || (lane.reason.kind === 'routing') === routing) return undefined;
  return routing
    ? `batch ${batchId} is stuck at a step (${lane.reason.kind}), not on routing`
    : `batch ${batchId} is stuck on routing, not at a step`;
}

/**
 * The digest of the out doc attempt `attempt` of `stepId` recorded, as `batch.approved` names its
 * plan; undefined when that attempt did not succeed.
 */
export function planDigest(batch: Batch, stepId: string, attempt: number): string | undefined {
  const ended = batch.steps.get(stepId)?.attempts.get(attempt);
  if (ended?.phase !== 'finished' || ended.outcome.kind !== 'succeeded') return undefined;
  return digestOf(JSON.stringify(ended.outcome.output));
}

/** Why a batch Stuck for a reason of `kind`, other than a plan's review, has no plan to approve. */
export function noPlanToReview(
  batchId: string,
  kind: Exclude<StuckReason['kind'], 'plan_review'>,
): string {
  return `batch ${batchId} is stuck on ${kind.replaceAll('_', ' ')}, not on a plan to review`;
}

/** An approval names the plan its batch waits with a review of, by its attempt and its digest. */
function approvable(
  state: State,
  event: Extract<Event, { type: 'batch.approved' }>,
): string | undefined {
  const { batchId, stepId, attempt, plan } = event;
  const batch = state.batches.get(batchId);
  if (batch?.lane.kind !== 'stuck') return undefined;
  const { reason } = batch.lane;
  if (reason.kind !== 'plan_review') return noPlanToReview(batchId, reason.kind);
  if (reason.stepId !== stepId || reason.attempt !== attempt) {
    return `batch ${batchId} waits for a review of the plan of ${reason.stepId} #${reason.attempt}, not of ${stepId} #${attempt}`;
  }
  const recorded = planDigest(batch, stepId, attempt);
  return recorded === plan
    ? undefined
    : `the plan of ${stepId} #${attempt} of batch ${batchId} is ${recorded ?? 'not recorded'}, not ${plan}`;
}

/**
 * A retry of a batch Stuck on routing, and an answer about broken files, send it back to Ordered, so
 * each needs a new routing deadline; every other resume goes on brewing and has none.
 */
function reordered(
  state: State,
  event: Extract<Event, { type: 'batch.resumed' }>,
): string | undefined {
  const lane = state.batches.get(event.batchId)?.lane;
  const needs =
    lane?.kind === 'stuck' &&
    ((lane.reason.kind === 'routing' && event.action === 'retry') ||
      lane.reason.kind === 'broken_project');
  if (needs === (event.routeBy !== undefined)) return undefined;
  return needs
    ? `batch ${event.batchId} goes back to ordered; its ${event.action} needs a routing deadline`
    : `batch ${event.batchId} goes on brewing; its ${event.action} takes no routing deadline`;
}

/**
 * Only an attempt that no later attempt replaced, and that Stuck did not abandon, may start or
 * finish; the prove attempts of a step run side by side, none replacing another.
 */
function replacedOrAbandoned(
  state: State,
  { batchId, stepId, attempt }: Extract<Event, { type: 'step.started' | 'step.finished' }>,
): string | undefined {
  const step = state.batches.get(batchId)?.steps.get(stepId);
  const current = step?.attempts.get(attempt);
  if (step === undefined || current === undefined) return undefined;
  const name = `attempt ${stepId}#${attempt} of batch ${batchId}`;
  if (latestAttempt(step)?.attempt !== attempt && current.proof === undefined)
    return `${name} is not the latest attempt of its step`;
  return current.phase !== 'finished' && current.abandoned
    ? `${name} was abandoned when the batch got stuck`
    : undefined;
}

/**
 * Why `stopped` is refused on an end: only the cancelled end of the latest attempt of its step,
 * which a person's stop abandoned while its batch is still Stuck on that stop, is recorded as the
 * stop's.
 */
export function stoppedEnd(
  state: State,
  {
    batchId,
    stepId,
    attempt,
    outcome,
  }: Pick<StepFinished, 'batchId' | 'stepId' | 'attempt' | 'outcome'>,
): string | undefined {
  const batch = state.batches.get(batchId);
  const step = batch?.steps.get(stepId);
  const current = step?.attempts.get(attempt);
  if (step === undefined || current === undefined) return undefined;
  const name = `attempt ${stepId}#${attempt} of batch ${batchId}`;
  if (latestAttempt(step)?.attempt !== attempt)
    return `${name} is not the latest attempt of its step`;
  // The stop that holds the batch abandoned it, not an earlier one a skip or a rewind left behind.
  const stopped =
    batch?.lane.kind === 'stuck' &&
    batch.lane.stopped?.some((one) => one.stepId === stepId && one.attempt === attempt) === true;
  if (!stopped) return `${name} was not abandoned by a stop`;
  return outcome.kind === 'cancelled'
    ? undefined
    : `${name} was stopped: only a cancelled end is the stop's, not a ${outcome.kind} one`;
}

type StepFinished = Extract<Event, { type: 'step.finished' }>;

/**
 * A rewind names the commit of each repository it resets; the batch of a sub-order or of a
 * claimed target issue only its own.
 */
function rewindable(
  state: State,
  event: Extract<Event, { type: 'batch.rewound' }>,
): string | undefined {
  const repos = Object.keys(event.shas);
  if (repos.length === 0) return 'rewind needs the commit of each repository';
  const only = (repo: string): boolean => repos.length === 1 && repos[0] === repo;
  const batch = state.batches.get(event.batchId);
  if (batch?.repo !== undefined) {
    return only(batch.repo) ? undefined : `issue ${batch.issue} of ${batch.repo} writes only there`;
  }
  const subOrder = batch === undefined ? undefined : state.subOrders.get(batch.issue);
  return subOrder !== undefined && !only(subOrder.repo)
    ? `sub-order ${subOrder.issue} writes only in ${subOrder.repo}`
    : undefined;
}

/** Whether `event` schedules a step of a batch on tap back along the route of its open pull request. */
function sentBack(state: State, event: Extract<Event, { type: 'step.scheduled' }>): boolean {
  const batch = state.batches.get(event.batchId);
  const { route } = event;
  return (
    batch?.lane.kind === 'on_tap' &&
    route?.why === 'pull_request' &&
    batch.lane.pullRequests.includes(route.pullRequest) &&
    batch.pullRequestEnds?.[route.pullRequest] === undefined
  );
}

/**
 * A batch records the end of a pull request it claimed (`foedrum pr`) in any lane, or opened (on
 * tap), waits for (Conditioning), or brews a fix of, Stuck or not.
 */
function endable(
  state: State,
  event: Extract<Event, { type: 'pull_request.ended' }>,
): string | undefined {
  const batch = state.batches.get(event.batchId);
  if (batch === undefined) return undefined;
  const { lane } = batch;
  const ours =
    claimedPullRequestsOf(batch).includes(event.pullRequest) ||
    followedPullRequests(batch).includes(event.pullRequest) ||
    (lane.kind === 'conditioning' &&
      lane.on.kind === 'merge' &&
      lane.on.pullRequest === event.pullRequest) ||
    ((lane.kind === 'brewing' || lane.kind === 'stuck') &&
      sentBackFrom(batch).has(event.pullRequest));
  return ours
    ? undefined
    : `batch ${event.batchId} neither opened nor waits for ${event.pullRequest}`;
}

/** A verdict, a review and a wait are of a pull request the batch opened, which has not ended. */
function openPullRequestOf(
  state: State,
  event: Extract<
    Event,
    {
      type:
        | 'pull_request.verdict_given'
        | 'pull_request.review_asked'
        | 'pull_request.merge_after_set'
        | 'pull_request.merge_after_cleared';
    }
  >,
): string | undefined {
  const batch = state.batches.get(event.batchId);
  if (batch === undefined) return undefined;
  const open =
    openedPullRequest(state, batch.id) === event.pullRequest &&
    batch.pullRequestEnds?.[event.pullRequest] === undefined;
  return open ? undefined : `batch ${batch.id} has no open pull request ${event.pullRequest}`;
}

/**
 * A batch records how an open pull request it opened merges with its base, and the checks on its
 * head; of one it claimed, only the checks.
 */
function checkable(
  state: State,
  event: Extract<
    Event,
    {
      type:
        | 'pull_request.base_checked'
        | 'pull_request.base_check_slot'
        | 'pull_request.pair_checked'
        | 'pull_request.checks_pending'
        | 'pull_request.checks_finished'
        | 'pull_request.reviews_read'
        | 'pull_request.checks_rerun';
    }
  >,
): string | undefined {
  const batch = state.batches.get(event.batchId);
  if (batch === undefined) return undefined;
  const { lane } = batch;
  // The reviews of the pull request a round brews for are recorded too.
  const brewing =
    event.type === 'pull_request.reviews_read' &&
    lane.kind === 'brewing' &&
    openedPullRequest(state, batch.id) === event.pullRequest;
  // A run that stopped after its batch left tap releases the slot it still held.
  const releasing =
    event.type === 'pull_request.base_check_slot' &&
    event.phase === 'released' &&
    lane.kind !== 'cancelled';
  const claimedChecks =
    (event.type === 'pull_request.checks_pending' ||
      event.type === 'pull_request.checks_finished') &&
    claimedPullRequestsOf(batch).includes(event.pullRequest);
  if (
    !brewing &&
    !releasing &&
    (lane.kind !== 'on_tap' || !(claimedChecks || lane.pullRequests.includes(event.pullRequest)))
  ) {
    return `batch ${event.batchId} has no open pull request ${event.pullRequest}`;
  }
  return batch.pullRequestEnds?.[event.pullRequest] === undefined
    ? undefined
    : `pull request ${event.pullRequest} of batch ${event.batchId} has ended`;
}

/**
 * A record of the checks on a pull request's head says something new: a pending record after
 * anything but a pending one, a finished record whose checks differ from the latest.
 */
function unrecorded(
  state: State,
  event: Extract<Event, { type: 'pull_request.checks_pending' | 'pull_request.checks_finished' }>,
): string | undefined {
  const latest = state.batches.get(event.batchId)?.pullRequestChecks?.[event.pullRequest];
  if (latest?.head !== event.head) return undefined;
  const same =
    event.type === 'pull_request.checks_pending'
      ? latest.kind === 'pending'
      : latest.kind === 'finished' && sameHeadChecks(latest, event);
  return same
    ? `the checks on ${event.head} of ${event.pullRequest} are already recorded`
    : undefined;
}

/**
 * A record of the reviews that ask for changes says something new: other reviews than the latest
 * record's, or a first record that names any.
 */
function unreviewed(
  state: State,
  event: Extract<Event, { type: 'pull_request.reviews_read' }>,
): string | undefined {
  const latest = state.batches.get(event.batchId)?.pullRequestReviews?.[event.pullRequest];
  return sameReviews(latest, event.reviews, event.more ?? 0)
    ? `the reviews of ${event.pullRequest} are already recorded`
    : undefined;
}

/** A pair of heads is recorded once on each batch. */
function unpaired(
  state: State,
  event: Extract<Event, { type: 'pull_request.pair_checked' }>,
): string | undefined {
  const latest = state.batches.get(event.batchId)?.pairChecks?.[event.other];
  const same =
    latest?.pullRequest === event.pullRequest &&
    latest.head === event.head &&
    latest.otherHead === event.otherHead;
  return same
    ? `${event.pullRequest} on ${event.head} is already checked against ${event.other} on ${event.otherHead}`
    : undefined;
}

/**
 * Whether `event` records the breakdown of the plan its batch's approval signed off, which waits
 * on tap: its plan names that approval's step and attempt.
 */
function appliesApproval(
  state: State,
  event: Extract<Event, { type: 'order.decomposed' }>,
): boolean {
  const batch = state.batches.get(event.batchId);
  const { approval } = batch ?? {};
  return (
    batch?.lane.kind === 'on_tap' &&
    approval !== undefined &&
    event.plan?.stepId === approval.stepId &&
    event.plan.attempt === approval.attempt
  );
}

/** A sub-order keeps its repository once it has batches: they, and their branches, live there. */
function keepsRepositories(
  state: State,
  event: Extract<Event, { type: 'order.decomposed' }>,
): string | undefined {
  for (const { issue, repo } of event.subOrders) {
    const earlier = state.subOrders.get(issue);
    if (earlier !== undefined && earlier.repo !== repo && earlier.batchIds.length > 0) {
      return `sub-order ${issue} has batches in ${earlier.repo}, so it cannot move to ${repo}`;
    }
  }
  return undefined;
}

/** A bottle bundles finished sub-orders of its own repository. */
function bottleable(
  state: State,
  event: Extract<Event, { type: 'bottle.opened' }>,
): string | undefined {
  for (const issue of event.subOrders) {
    const subOrder = state.subOrders.get(issue);
    if (subOrder === undefined) return `sub-order ${issue} does not exist`;
    if (subOrder.repo !== event.repo) {
      return `sub-order ${issue} targets ${subOrder.repo}, not ${event.repo}`;
    }
    const onTap = subOrder.batchIds.some(
      (batchId) => state.batches.get(batchId)?.lane.kind === 'on_tap',
    );
    if (!onTap) return `sub-order ${issue} has no batch on tap`;
  }
  return undefined;
}
