// The supervisor's pure core: from the folded state, the due deadlines and the expired leases, the
// engine commands one tick issues (docs/design/engine/invariants.md). It never builds events:
// decide does, so the supervisor cannot do what the state machine refuses.

import { type AttemptRef, attemptKey } from './attempt-key.ts';
import { waitsForAsker } from './broken-project.ts';
import { type CheckSlots, queuedForSlot, type Starts } from './check-slots.ts';
import type { EngineCommand } from './decide.ts';
import type { DueBatch, Lease } from './event-store.ts';
import { attemptsUnderWay, type Batch, deadlineHeld, pauseOf, type State } from './fold.ts';
import { waitsForOpenSlot } from './limits.ts';
import { lostBecause, lostReason } from './lost-reason.ts';
import {
  causeOf,
  fixHeld,
  mergedWhileStuck,
  onlyReruns,
  pullRequestProblem,
  recipeHasWayBack,
} from './pull-request-fix.ts';
import type { Recipes, Stall } from './recipes.ts';
import { type Repositories, recipesFor } from './shelf.ts';
import type { FlushResult } from './state-branch-git.ts';

/** Why an attempt is lost, as the supervisor records it: whose lease ran out, and when. */
export const expiredLeaseReason = (owner: string, expiresAt: Date): string =>
  `the lease of ${owner} expired at ${expiresAt.toISOString()}`;

export { lostReason };

/** A failed attempt's reason as a person reads it: a lost attempt's in plain words. */
export const plainReason = (reason: string): string => {
  const because = lostBecause(reason);
  return because === undefined ? reason : lostReason(because);
};

/**
 * What the runner knows about a running attempt: when its process last showed a sign of life,
 * which for claude is the last line of its stream.
 */
export interface AttemptProgress {
  lastProgressAt: Date;
  /** Always 0: the stall judges no turns, but the stalled event still records the field. */
  turnsWithoutProgress: number;
  /** For display: the main thread's turns so far; a brewer's attempt only. */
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
  repositories?: Repositories | undefined;
  now: Date;
  /** The Brewery's open-order limit, which a continued order's wait for a slot reads; none by default. */
  openOrders?: number;
  /** The Brewery's cap on check steps that run at once, if it sets one. */
  checkSlots?: CheckSlots;
  /** Whether the driver gave the check `ref` its slot already, moving its deadline; none by default. */
  slotGiven?: (ref: AttemptRef) => boolean;
  /** Whether a driver would start a scheduled attempt; every one by default. */
  starts?: Starts;
  /** Whether this driver's start expired the lease: its attempt is lost, never expired. None by default. */
  expiredAtStart?: (lease: Lease) => boolean;
}

/** An engine command about one batch. */
type BatchCommand = Extract<EngineCommand, { batchId: string }>;

export interface TickPlan {
  /** At most one per batch, but for the lose of each child of a parallel group this start expired. */
  commands: BatchCommand[];
  /** Every expired lease but those of lost attempts it leaves to the next tick. */
  releaseLeases: string[];
  /** The batches whose reading threw, each once: they get no command this tick. */
  failed?: { batchId: string; error: unknown }[];
}

/**
 * The commands one tick issues: deadlines first (invariant I5), except for an attempt whose lease
 * this driver's start expired, then lost, then stalled attempts.
 */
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
  // A check that waits for a slot, until its driver gives it the slot and its deadline.
  const waitsForCheck = (batch: Batch, ref: AttemptRef): boolean => {
    if (checkSlots === undefined) return false;
    if (
      !checkSlots.isCheck(batch, ref.stepId, ref.attempt, state) ||
      input.slotGiven?.(ref) === true
    ) {
      return false;
    }
    // A check no driver would start has nobody to give it the slot: its deadline holds.
    if (input.starts?.(ref) === false) return false;
    return queuedForSlot(state, checkSlots, ref, input.starts);
  };
  const recipesOf = (batch: Batch) => recipesFor(recipes, state, batch.id, input.repositories);
  // One command per batch: the first one decided makes the others moot.
  const commands = new Map<string, BatchCommand>();
  const issue = (command: BatchCommand | undefined): void => {
    if (command !== undefined && !commands.has(command.batchId)) {
      commands.set(command.batchId, command);
    }
  };
  // A batch whose reading threw gets nothing more this tick: the others keep their deadlines (I5),
  // and a deadline that could not be read is not passed over for a lesser command.
  const failed = new Map<string, unknown>();
  const reading = (batchId: string, read: () => BatchCommand | undefined): void => {
    if (commands.has(batchId) || failed.has(batchId)) return;
    try {
      issue(read());
    } catch (error) {
      failed.set(batchId, error);
    }
  };
  // The attempts whose lease this driver's start expired died with its earlier run: the lost rule
  // below takes them, never the deadline, which would leave a batch Stuck after a long stop.
  const lostAtStart = new Set(
    expiredLeases
      .filter((lease) => input.expiredAtStart?.(lease) === true)
      .map((lease) => lease.attemptKey),
  );
  for (const { batchId } of due) {
    const batch = state.batches.get(batchId);
    if (batch !== undefined) {
      reading(batchId, () =>
        dueCommand(
          state,
          batch,
          now,
          recipesOf(batch),
          openOrders,
          waitsForCheck,
          lostAtStart,
          input.repositories,
        ),
      );
    }
  }
  // The expired leases of lost attempts this tick leaves to the next: a batch's other children
  // of a parallel group, or one of a batch that threw, which would otherwise wait out their
  // deadline with no lease. A child whose lease this start expired is lost now: its deadline may
  // be past, and the next tick would find it due.
  const kept = new Set<string>();
  const siblingsLost: BatchCommand[] = [];
  for (const lease of expiredLeases) {
    const { attemptKey: key, owner, expiresAt } = lease;
    const ref = attemptKey.decode(key);
    const batch = ref && state.batches.get(ref.batchId);
    const lost = batch && running(batch).find((attempt) => isSame(attempt, ref));
    if (lost?.phase !== 'started') continue;
    const loses = commands.get(lost.batchId)?.kind === 'lose';
    if (failed.has(lost.batchId) || (loses && !lostAtStart.has(key))) {
      kept.add(key);
      continue;
    }
    const command: BatchCommand = {
      kind: 'lose',
      batchId: lost.batchId,
      stepId: lost.stepId,
      attempt: lost.attempt,
      reason: expiredLeaseReason(owner, expiresAt),
    };
    if (loses) siblingsLost.push(command);
    else issue(command);
  }
  for (const batch of state.batches.values()) {
    reading(batch.id, () => stallCommand(batch, progress, recipesOf(batch), now));
  }
  for (const batch of state.batches.values()) {
    reading(batch.id, () => fixCommand(state, batch, recipesOf(batch)));
  }
  for (const batch of state.batches.values()) {
    reading(batch.id, () =>
      mergedWhileStuck(batch).length > 0 ? { kind: 'end_merged', batchId: batch.id } : undefined,
    );
  }
  return {
    commands: [...commands.values(), ...siblingsLost],
    releaseLeases: expiredLeases.map((lease) => lease.attemptKey).filter((key) => !kept.has(key)),
    ...(failed.size === 0
      ? {}
      : { failed: [...failed].map(([batchId, error]) => ({ batchId, error })) }),
  };
};

/** The stall of a running attempt of `batch`, the first of its steps that has one. */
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

/** What a due deadline asks of `batch`: expire, remind or `unrouted`. */
function dueCommand(
  state: State,
  batch: Batch,
  now: Date,
  recipes: Recipes,
  openOrders: number,
  waitsForCheck: (batch: Batch, ref: AttemptRef) => boolean,
  lostAtStart: ReadonlySet<string>,
  repositories: Repositories | undefined,
): BatchCommand | undefined {
  const { lane } = batch;
  const isDue = (at: string): boolean => Date.parse(at) <= now.getTime();
  switch (lane.kind) {
    case 'brewing': {
      // An attempt that has not started is held, its deadline with it, while its order is paused or
      // waits for a slot.
      const held =
        pauseOf(state, batch) !== undefined || waitsForOpenSlot(state, batch, openOrders);
      // An interactive step's open session is a person's wait, with no deadline: its lease ends it
      // when its driver dies.
      const recipe = batch.recipe && recipes.find(batch.recipe.name);
      const open = (attempt: { phase: string; stepId: string }): boolean =>
        attempt.phase === 'started' &&
        recipe?.has(attempt.stepId) === true &&
        recipe.interactive(attempt.stepId);
      // Under a cap on check steps, a check that waits for a slot keeps waiting, and gets its
      // deadline from its start.
      const waits = (attempt: AttemptRef & { phase: string }): boolean =>
        attempt.phase === 'scheduled' && (held || waitsForCheck(batch, attempt));
      const [late] = running(batch)
        .filter(
          (attempt) =>
            isDue(attempt.deadlineAt) &&
            !waits(attempt) &&
            !open(attempt) &&
            !attempt.held &&
            !lostAtStart.has(attemptKey.encode(attempt)),
        )
        .sort((a, b) => Date.parse(a.deadlineAt) - Date.parse(b.deadlineAt));
      return (
        late && { kind: 'expire', batchId: batch.id, stepId: late.stepId, attempt: late.attempt }
      );
    }
    case 'ordered':
      // A wind-down holds routing, so an Ordered batch's routing deadline waits for serve's stop.
      if (state.windDown !== undefined) return undefined;
      // Nor does one that waits for the question about its repository's broken files expire.
      return isDue(lane.routeBy) && !waitsForAsker(state, batch.id, repositories)
        ? { kind: 'unrouted', batchId: batch.id }
        : undefined;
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
 * The command that sends `batch` back from its open pull request when a check of its latest head
 * failed and its recipe has an onPullRequestFail route. Derived from the folded state alone, so the
 * next tick after a kill issues it again, and decide refuses it once the batch has left on tap.
 */
function fixCommand(state: State, batch: Batch, recipes: Recipes): BatchCommand | undefined {
  if (batch.lane.kind !== 'on_tap' || batch.recipe === undefined) return undefined;
  if (!recipeHasWayBack(recipes, batch.recipe.name)) return undefined;
  if (fixHeld(state, batch)) return undefined;
  const problem = pullRequestProblem(state, batch);
  if (problem === undefined) return undefined;
  const { pullRequest, head } = problem;
  // A failure its round's brewer judged not this change's runs again once instead, and so do
  // checks that never ran the tests, with no round counted.
  if (onlyReruns(batch, problem)) {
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

type Running = AttemptRef & {
  phase: 'scheduled' | 'started';
  deadlineAt: string;
  /** It waits for an evaluation issue, which holds its deadline. */
  held: boolean;
};

/**
 * The attempts of a brewing batch that run: each the latest of its step, or a prove attempt (they
 * run side by side), neither finished nor abandoned.
 */
function running(batch: Batch): Running[] {
  if (batch.lane.kind !== 'brewing') return [];
  const result: Running[] = [];
  for (const [stepId, step] of batch.steps) {
    for (const each of attemptsUnderWay(step)) {
      const { phase, attempt, deadlineAt } = each;
      const held = deadlineHeld(each);
      result.push({ batchId: batch.id, stepId, attempt, phase, deadlineAt, held });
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
 * fails `deadlineMs` after the first failure, so the engine raises attention once.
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
