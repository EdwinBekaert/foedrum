// The supervisor's pure core (architecture §4.4, ADR 0025, ADR 0027): from the folded state, the
// due deadlines and the expired leases, the engine commands one tick issues. It never builds events:
// decide does, so the supervisor cannot do what the state machine refuses.

import { CELLAR_OWNER } from '../schemas/commands.ts';
import type { StepOutcome } from '../schemas/step-outcome.ts';
import { type AttemptRef, attemptKey } from './attempt-key.ts';
import { type CheckSlots, queuedForSlot, type Starts } from './check-slots.ts';
import type { EngineCommand } from './decide.ts';
import type { DueBatch, Lease } from './event-store.ts';
import { type Batch, pauseOf, runningAttempt, type State } from './fold.ts';
import { waitsForOpenSlot } from './limits.ts';
import {
  causeOf,
  fixHeld,
  judgedNotOurs,
  pullRequestProblem,
  pullRequestRoute,
} from './pull-request-fix.ts';
import type { Recipes, Stall } from './recipes.ts';
import type { FlushResult } from './state-branch-git.ts';

/** Why an attempt is lost, as the supervisor records it: whose lease ran out, and when (ADR 0027). */
export const expiredLeaseReason = (owner: string, expiresAt: Date): string =>
  `the lease of ${owner} expired at ${expiresAt.toISOString()}`;

/** The reason a lost attempt finishes with, which decide records (ADR 0027). */
export const lostReason = (reason: string): string => `the attempt was lost: ${reason}`;

// The reason of an attempt lost because its lease ran out, as lostReason and expiredLeaseReason
// make it.
const LOST_REASON = new RegExp(
  `^${lostReason(String.raw`the lease of (.+) expired at \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z`)}$`,
);

/**
 * Why an attempt was lost, in a person's words: the driver that ran it stopped, named by what it
 * is rather than its owner, and no UTC time a reader would take as local (#277). Undefined for any
 * other reason, which reads as it was recorded.
 */
export const lostBecause = (reason: string): string | undefined => {
  const owner = LOST_REASON.exec(reason)?.[1];
  if (owner === undefined) return undefined;
  const driver = owner === CELLAR_OWNER ? 'the Cellar' : 'the driver';
  return `${driver} running it stopped, so its lease ran out`;
};

/**
 * Whether `outcome` is the end of an attempt lost because its driver stopped (ADR 0529): it counts
 * against no retry, and the next driver starts it again. A loss for any other reason is a failure.
 */
export const lostToStoppedDriver = (outcome: StepOutcome): boolean =>
  outcome.kind === 'failed' && lostBecause(outcome.reason) !== undefined;

/** A failed attempt's reason as a person reads it: a lost attempt's in plain words. */
export const plainReason = (reason: string): string => {
  const because = lostBecause(reason);
  return because === undefined ? reason : lostReason(because);
};

/**
 * What the runner (#11) knows about a running attempt: when its process last showed a sign of
 * life, which for claude is the last line of its stream (ADR 0027 as amended by ADR 0457).
 */
export interface AttemptProgress {
  lastProgressAt: Date;
  /** Always 0 since ADR 0457: the stall judges no turns; the stalled event still records the field. */
  turnsWithoutProgress: number;
  /** For display (ADR 0174): the main thread's turns so far; a brewer's attempt only. */
  turn?: number;
  /** For display: the latest main-thread tool call, reduced to its name and one safe word. */
  lastTool?: { name: string; word?: string };
  /** For display: whether a denial came after the latest main-thread tool call. */
  denied?: boolean;
  /** For display: whether the repository's setup runs, before claude starts. */
  settingUp?: boolean;
}

/** The runner's progress signals; `undefined` for an attempt it does not run. */
export interface ProgressSource {
  progress(attempt: AttemptRef): AttemptProgress | undefined;
}

export interface TickInput {
  state: State;
  /** The batches whose pending deadline is due (`EventStore.batchesPastDeadline(now)`). */
  due: readonly DueBatch[];
  /** The leases that expired (`EventStore.expiredLeases(now)`). */
  expiredLeases: readonly Lease[];
  progress: ProgressSource;
  recipes: Recipes;
  now: Date;
  /** The Brewery's open-order limit (ADR 0217), which a continued order's wait for a slot reads (ADR 0464); none by default. */
  openOrders?: number;
  /** The Brewery's cap on check steps that run at once, if it sets one (ADR 0526). */
  checkSlots?: CheckSlots;
  /** Whether the driver gave the check `ref` its slot already, moving its deadline; none by default. */
  slotGiven?: (ref: AttemptRef) => boolean;
  /** Whether a driver would start a scheduled attempt; every one by default (ADR 0526). */
  starts?: Starts;
}

/** An engine command about one batch. */
type BatchCommand = Extract<EngineCommand, { batchId: string }>;

export interface TickPlan {
  /** At most one per batch, to decide in this order. */
  commands: BatchCommand[];
  /** Every expired lease but those of lost attempts it leaves to the next tick (ADR 0168). */
  releaseLeases: string[];
  /** A closed usage window's reopen is due, before the batches' commands (ADR 0206, ADR 0215). */
  reopen?: true;
  /** The batches whose reading threw, each once: they get no command this tick (ADR 0328). */
  failed?: { batchId: string; error: unknown }[];
}

/** The commands one tick issues: deadlines first (invariant I5), then lost, then stalled attempts. */
export const planTick = (input: TickInput): TickPlan => {
  const {
    state,
    due,
    expiredLeases,
    progress,
    recipes,
    now,
    checkSlots,
    openOrders = Number.POSITIVE_INFINITY,
  } = input;
  // A check that waits for a slot, until its driver gives it the slot and its deadline (ADR 0526).
  const waitsForCheck = (batch: Batch, ref: AttemptRef): boolean => {
    if (checkSlots === undefined) return false;
    if (!checkSlots.isCheck(batch, ref.stepId) || input.slotGiven?.(ref) === true) return false;
    // A check no driver would start has nobody to give it the slot: its deadline holds.
    if (input.starts?.(ref) === false) return false;
    return queuedForSlot(state, checkSlots, ref, input.starts);
  };
  // One command per batch: the first one decided makes the others moot.
  const commands = new Map<string, BatchCommand>();
  const issue = (command: BatchCommand | undefined): void => {
    if (command !== undefined && !commands.has(command.batchId)) {
      commands.set(command.batchId, command);
    }
  };
  // A batch whose reading threw gets nothing more this tick: the others keep their deadlines (I5),
  // and a deadline that could not be read is not passed over for a lesser command (ADR 0328).
  const failed = new Map<string, unknown>();
  const reading = (batchId: string, read: () => BatchCommand | undefined): void => {
    if (commands.has(batchId) || failed.has(batchId)) return;
    try {
      issue(read());
    } catch (error) {
      failed.set(batchId, error);
    }
  };
  for (const { batchId } of due) {
    const batch = state.batches.get(batchId);
    if (batch !== undefined)
      reading(batchId, () => dueCommand(state, batch, now, recipes, openOrders, waitsForCheck));
  }
  // The expired leases of lost attempts this tick leaves to the next: a batch's other children
  // of a parallel group, or one of a batch that threw, which would otherwise wait out their
  // deadline with no lease (ADR 0168, ADR 0328).
  const kept = new Set<string>();
  for (const { attemptKey: key, owner, expiresAt } of expiredLeases) {
    const ref = attemptKey.decode(key);
    const batch = ref && state.batches.get(ref.batchId);
    const lost = batch && running(batch).find((attempt) => isSame(attempt, ref));
    if (lost?.phase !== 'started') continue;
    if (commands.get(lost.batchId)?.kind === 'lose' || failed.has(lost.batchId)) {
      kept.add(key);
      continue;
    }
    const reason = expiredLeaseReason(owner, expiresAt);
    issue({
      kind: 'lose',
      batchId: lost.batchId,
      stepId: lost.stepId,
      attempt: lost.attempt,
      reason,
    });
  }
  for (const batch of state.batches.values()) {
    reading(batch.id, () => stallCommand(batch, progress, recipes, now));
  }
  // A batch on tap whose pull request failed on the head it pushed goes back (ADR 0219).
  for (const batch of state.batches.values()) {
    reading(batch.id, () => fixCommand(state, batch, recipes));
  }
  // A window is every batch's: whichever supervisor ticks first reopens it (ADR 0206), and each
  // reopens at its own reset (ADR 0215).
  const reopen = Object.values(state.usageWindows).some(
    (window) => Date.parse(window.reopensAt) <= now.getTime(),
  );
  return {
    commands: [...commands.values()],
    releaseLeases: expiredLeases.map((lease) => lease.attemptKey).filter((key) => !kept.has(key)),
    ...(reopen ? { reopen: true as const } : {}),
    ...(failed.size === 0
      ? {}
      : { failed: [...failed].map(([batchId, error]) => ({ batchId, error })) }),
  };
};

/** The stall of a running attempt of `batch`, the first of its steps that has one (ADR 0027). */
function stallCommand(
  batch: Batch,
  progress: ProgressSource,
  recipes: Recipes,
  now: Date,
): BatchCommand | undefined {
  const recipe = batch.recipe && recipes.find(batch.recipe.name);
  for (const { phase, batchId, stepId, attempt } of running(batch)) {
    // A step the recipe file no longer has (renamed under the batch) has no stall limit: its
    // deadline still holds, and asking the recipe about it would throw on every tick.
    const limit = recipe?.has(stepId) === true ? recipe.stall(stepId) : undefined;
    const signal =
      phase === 'started' ? progress.progress({ batchId, stepId, attempt }) : undefined;
    if (limit !== undefined && signal !== undefined && isStalled(limit, signal, now)) {
      const { lastProgressAt, turnsWithoutProgress } = signal;
      return { kind: 'stall', batchId, stepId, attempt, lastProgressAt, turnsWithoutProgress };
    }
  }
  return undefined;
}

/** What a due deadline asks of `batch`: expire, remind (ADR 0025) or `unrouted` (ADR 0032). */
function dueCommand(
  state: State,
  batch: Batch,
  now: Date,
  recipes: Recipes,
  openOrders: number,
  waitsForCheck: (batch: Batch, ref: AttemptRef) => boolean = () => false,
): BatchCommand | undefined {
  const { lane } = batch;
  const isDue = (at: string): boolean => Date.parse(at) <= now.getTime();
  switch (lane.kind) {
    case 'brewing': {
      // A paused batch's attempt that has not started waits for continue, not its step (ADR 0202),
      // and a continued order's, only while it waits for a slot (ADR 0464), and any while a usage
      // window is closed for its reopen, whatever its family (ADR 0206, ADR 0215).
      const held =
        pauseOf(state, batch) !== undefined ||
        waitsForOpenSlot(state, batch, openOrders) ||
        Object.keys(state.usageWindows).length > 0;
      // An interactive step's open session is a person's wait, with no deadline: its lease ends it
      // when its driver dies (ADR 0222).
      const recipe = batch.recipe && recipes.find(batch.recipe.name);
      const open = (attempt: { phase: string; stepId: string }): boolean =>
        attempt.phase === 'started' &&
        recipe?.has(attempt.stepId) === true &&
        recipe.interactive(attempt.stepId);
      // Under a cap on check steps, a check that waits for a slot keeps waiting, and gets its
      // deadline from its start (ADR 0526).
      const waits = (attempt: AttemptRef & { phase: string }): boolean =>
        attempt.phase === 'scheduled' && (held || waitsForCheck(batch, attempt));
      const [late] = running(batch)
        .filter((attempt) => isDue(attempt.deadlineAt) && !waits(attempt) && !open(attempt))
        .sort((a, b) => Date.parse(a.deadlineAt) - Date.parse(b.deadlineAt));
      return (
        late && { kind: 'expire', batchId: batch.id, stepId: late.stepId, attempt: late.attempt }
      );
    }
    case 'ordered':
      // A wind-down holds routing, so an Ordered batch's routing deadline waits for serve's stop
      // (ADR 0472).
      if (state.windDown !== undefined) return undefined;
      return isDue(lane.routeBy) ? { kind: 'unrouted', batchId: batch.id } : undefined;
    case 'conditioning':
    case 'stuck':
      return isDue(lane.remindAt) ? { kind: 'remind', batchId: batch.id } : undefined;
    case 'on_tap':
    case 'cancelled':
      return undefined;
    default: {
      const unhandled: never = lane;
      throw new Error(`Unhandled lane ${JSON.stringify(unhandled)}`);
    }
  }
}

/**
 * The command that sends `batch` back from its open pull request (ADR 0219): on tap, its latest
 * base check of the head of its latest push failed on the merged tree (ADR 0226) or its latest
 * record of the checks on that head failed, its recipe has an onPullRequestFail route, and no pause
 * holds it (ADR 0202). Derived from the folded state alone, so the next tick after a kill issues it
 * again, and decide refuses it once the batch has left on tap.
 */
function fixCommand(state: State, batch: Batch, recipes: Recipes): BatchCommand | undefined {
  if (batch.lane.kind !== 'on_tap' || batch.recipe === undefined) return undefined;
  const recipe = recipes.find(batch.recipe.name);
  if (recipe === undefined || pullRequestRoute(recipe) === undefined) return undefined;
  if (fixHeld(state, batch)) return undefined;
  const problem = pullRequestProblem(state, batch);
  if (problem === undefined) return undefined;
  const { pullRequest, head } = problem;
  // A failure its round's brewer judged not this change's runs again once instead (ADR 0432).
  if (problem.kind === 'checks' && judgedNotOurs(batch, problem)) {
    return { kind: 'rerun_checks', batchId: batch.id, pullRequest, head };
  }
  return {
    kind: 'fix_pull_request',
    batchId: batch.id,
    pullRequest,
    head,
    cause: causeOf(problem),
  };
}

type Running = AttemptRef & { phase: 'scheduled' | 'started'; deadlineAt: string };

/** The attempts of a brewing batch that run: each the latest of its step, neither finished nor abandoned. */
function running(batch: Batch): Running[] {
  if (batch.lane.kind !== 'brewing') return [];
  const result: Running[] = [];
  for (const [stepId, step] of batch.steps) {
    const latest = runningAttempt(step);
    if (latest !== undefined) {
      const { phase, attempt, deadlineAt } = latest;
      result.push({ batchId: batch.id, stepId, attempt, phase, deadlineAt });
    }
  }
  return result;
}

const isSame = (a: AttemptRef, b: AttemptRef): boolean =>
  a.stepId === b.stepId && a.attempt === b.attempt;

const isStalled = (limit: Stall, signal: AttemptProgress, now: Date): boolean =>
  now.getTime() - signal.lastProgressAt.getTime() >= limit.minutes * 60_000;

/** Since when flushes of the state branch fail, and whether that was already reported. */
export type FlushWatch = { failingSince: Date; reported: boolean } | undefined;

/**
 * Follows the state branch's flushes: `overdueSince` is set once, on the first flush that still
 * fails `deadlineMs` after the first failure, so the engine raises attention once (ADR 0024 as amended by ADR 0027).
 */
export const watchFlush = (
  watch: FlushWatch,
  outcome: FlushResult['kind'],
  now: Date,
  deadlineMs: number,
): { watch: FlushWatch; overdueSince?: Date } => {
  if (outcome !== 'failed') return { watch: undefined };
  if (watch === undefined) return { watch: { failingSince: now, reported: false } };
  if (!watch.reported && now.getTime() - watch.failingSince.getTime() >= deadlineMs) {
    return { watch: { ...watch, reported: true }, overdueSince: watch.failingSince };
  }
  return { watch };
};
