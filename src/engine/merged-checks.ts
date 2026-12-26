// The checks of an open pull request's merged tree: the intake pass hands a clean
// merge-tree of a moved base on, and this run reads the batch's checks on the merged tree, one run
// at a time in the Cellar, beside the ticks and the pass. Under the Brewery's cap on check steps a
// run waits for a check slot first. No check is recorded until a run ends, so a kill
// loses no run: the next pass finds the tip moved and hands it on again.

import { messageOf } from '../platform/errors.ts';
import { type GravityReading, MAX_UNCHECKED_LENGTH } from '../schemas/events.ts';
import type { CheckRef } from '../schemas/recipe.ts';
import {
  type CheckSlots,
  mergedTreeRef,
  queuedForSlot,
  type Starts,
  waitsForSlot,
} from './check-slots.ts';
import type { CommandLog } from './command-log.ts';
import type { RecordedEvent } from './decide.ts';
import type { Batch } from './fold.ts';
import type { StepChecks } from './recipe-files.ts';
import type { Asked, Recipes } from './recipes.ts';

/** A pull request whose base moved to `tip` and merges cleanly with it, due for its checks. */
export interface MergedCheckDue {
  batchId: string;
  pullRequest: string;
  /** The base branch, as the remote names it. */
  branch: string;
  tip: string;
  /** The commit Foedrum pushed. */
  head: string;
  /** How many checks of the pull request the log held when it was handed on. */
  checked: number;
}

/** How a run on the merged tree ended. */
export type MergedCheckEnd =
  | { kind: 'passed' }
  | { kind: 'failed'; reading: GravityReading }
  /** The checks did not run: the merged tree could not be made, or the checks not found. */
  | { kind: 'unchecked'; why: string }
  /** The engine's stop ended it: nothing is recorded. */
  | { kind: 'stopped' };

/** The checks a batch's merged tree is read with: its recipe's step that merges the base. */
export interface MergedCheckStep {
  stepId: string;
  refs: readonly CheckRef[];
  deadlineMs: number;
}

/**
 * The most a run may take, so the cleanup's floor of an hour (`OWN_GIT_DIR_FLOOR_MS`) holds for
 * what it leaves.
 */
export const MOST_RUN_MS = 55 * 60_000;

/**
 * The check step of `batch`'s recipe whose checks the merged tree is read with, the one that
 * merges the base before it runs; `undefined` when it has none.
 */
export const mergedCheckStep = (
  recipes: Recipes,
  checks: StepChecks,
  batch: Batch,
  asked?: Asked,
): MergedCheckStep | undefined => {
  const name = batch.recipe?.name;
  const recipe = name === undefined ? undefined : recipes.find(name, asked);
  const stepId = recipe?.steps.find((id) => recipe.mergesBase(id));
  if (name === undefined || recipe === undefined || stepId === undefined) return undefined;
  const refs = checks.find(name, stepId, asked);
  if (refs === undefined || refs.length === 0) return undefined;
  return { stepId, refs, deadlineMs: Math.min(recipe.deadlineMs(stepId), MOST_RUN_MS) };
};

export interface MergedChecksOptions {
  log: CommandLog;
  clock: () => Date;
  /** Reads the checks on the merged tree of `due`; ends `stopped` once `signal` aborts. */
  run: (due: MergedCheckDue, signal: AbortSignal) => Promise<MergedCheckEnd>;
  /** What it could not do: a run that threw, a refused record. */
  failed: (what: string, error: unknown) => void;
  /**
   * The Brewery's cap on check steps, none without one: a run then waits for a check slot among
   * the checks of the Brewery. Read at every poll, so a getter follows a cap that changes.
   */
  slots?: CheckSlots | undefined;
  /** Whether a driver would start a scheduled check: the checks it would not hold no slot back. */
  starts?: Starts;
}

export interface MergedChecks {
  /** Queues `due`, at its newest tip once per pull request. */
  due(due: MergedCheckDue): void;
  /** Starts the next run when none is underway; never waits for it. */
  poll(signal: AbortSignal): void;
  /** Ends when no run is underway. */
  settled(): Promise<void>;
}

/** Whether `pullRequest` is open and its `batch` On tap with it. */
const isOpenOnTap = (batch: Batch | undefined, pullRequest: string): batch is Batch =>
  batch?.lane.kind === 'on_tap' &&
  batch.lane.pullRequests.includes(pullRequest) &&
  batch.pullRequestEnds?.[pullRequest] === undefined;

/**
 * Whether `due` is still to run, or to record: its pull request open on tap, and no check recorded
 * since it was handed on, so a newer tip's check or a moved branch stands.
 */
const stillDue = (log: CommandLog, due: MergedCheckDue): boolean => {
  const batch = log.state().batches.get(due.batchId);
  if (!isOpenOnTap(batch, due.pullRequest)) return false;
  const checks = batch.baseChecks?.filter((check) => check.pullRequest === due.pullRequest) ?? [];
  return checks.length === due.checked;
};

/** A reason as the log keeps it: its first line, at most MAX_UNCHECKED_LENGTH characters. */
const reasonOf = (why: string): string => {
  const line = why.split(/\r?\n/).find((each) => each.trim() !== '') ?? 'the run failed';
  return line.trim().slice(0, MAX_UNCHECKED_LENGTH);
};

export const createMergedChecks = (options: MergedChecksOptions): MergedChecks => {
  const { log, clock, run, failed, starts } = options;
  // The due runs by pull request, in the order they came; each at its newest tip.
  const queue = new Map<string, MergedCheckDue>();
  let running: { due: MergedCheckDue; ended: Promise<void>; stop: AbortController } | undefined;

  const issue = (what: string, due: Pick<MergedCheckDue, 'pullRequest'>, event: RecordedEvent) => {
    const decision = log.issue({ kind: 'record', event }, clock());
    if (decision.kind === 'refused') {
      failed(`recording ${what} of ${due.pullRequest}`, new Error(decision.reason));
    }
  };

  const record = (due: MergedCheckDue, found: { failed?: GravityReading; unchecked?: string }) => {
    // Another writer checked the pull request while it ran.
    if (!stillDue(log, due)) return;
    issue('the checks', due, {
      type: 'pull_request.base_checked',
      batchId: due.batchId,
      pullRequest: due.pullRequest,
      branch: due.branch,
      tip: due.tip,
      head: due.head,
      ...found,
    });
  };

  /**
   * Whether the run of `due` takes a check slot now: it records that it waits, once while
   * it does, then that it holds a slot when the checks queued before it leave one free. Its place
   * in the queue is its deadline, the longest a run may take from when it began to wait: a wait that
   * outlasts its record writes it again with that deadline and a later lapse, so it keeps its place.
   */
  const takesSlot = (due: MergedCheckDue, capped: CheckSlots): boolean => {
    const ref = mergedTreeRef(due.batchId);
    const slot = (phase: 'waits' | 'taken', place?: string) => {
      const lapsesAt = new Date(clock().getTime() + MOST_RUN_MS).toISOString();
      issue('the check slot', due, {
        type: 'pull_request.base_check_slot',
        batchId: due.batchId,
        pullRequest: due.pullRequest,
        phase,
        deadlineAt: place ?? lapsesAt,
        ...(place === undefined ? {} : { lapsesAt }),
      });
    };
    // A run that held a slot when serve stopped waits again like any other.
    if (!queuedForSlot(log.state(), capped, ref, starts)) {
      const earlier = log.state().batches.get(due.batchId)?.baseCheckSlot;
      const waited = earlier?.phase === 'waits' && earlier.pullRequest === due.pullRequest;
      slot('waits', waited ? earlier.deadlineAt : undefined);
    }
    if (waitsForSlot(log.state(), capped, ref, starts)) return false;
    slot('taken');
    return true;
  };

  /**
   * Frees the slot `due`'s run still holds once it ended with no record of its own: the intake
   * pass's conflict or moved branch leaves the slot to the run, also when that sent its batch to
   * the fix step. A pull request that ended or whose batch was cancelled holds
   * no slot in the count, and the log refuses a record of it.
   */
  const release = (due: Pick<MergedCheckDue, 'batchId' | 'pullRequest'>) => {
    const batch = log.state().batches.get(due.batchId);
    const held = batch?.baseCheckSlot;
    if (
      held?.pullRequest !== due.pullRequest ||
      batch?.lane.kind === 'cancelled' ||
      batch?.pullRequestEnds?.[due.pullRequest] !== undefined
    ) {
      return;
    }
    issue('the check slot', due, {
      type: 'pull_request.base_check_slot',
      batchId: due.batchId,
      pullRequest: due.pullRequest,
      phase: 'released',
      deadlineAt: held.deadlineAt,
    });
  };

  /**
   * Frees each slot taken by a serve that is gone, whose batch left tap or whose pull request's
   * latest check is a conflict or a moved branch: no run of this serve holds it, a batch off tap
   * starts no run, and a moved branch is checked no more, so no new run would replace it. A slot
   * of a batch on tap with no such check keeps its place until it lapses. The
   * one run of this serve holds its own slot, the batch `except`.
   */
  const freeLeftByServe = (except?: string) => {
    for (const batch of log.state().batches.values()) {
      const slot = batch.baseCheckSlot;
      if (slot?.phase !== 'taken' || batch.id === except) continue;
      const latest = batch.baseChecks?.findLast((each) => each.pullRequest === slot.pullRequest);
      const abandoned = latest?.conflicts !== undefined || latest?.branchMoved !== undefined;
      if (batch.lane.kind === 'on_tap' && !abandoned) continue;
      release({ batchId: batch.id, pullRequest: slot.pullRequest });
    }
  };

  const runOne = async (due: MergedCheckDue, signal: AbortSignal): Promise<void> => {
    let end: MergedCheckEnd;
    try {
      end = await run(due, signal);
    } catch (error) {
      if (signal.aborted) return;
      failed(`checking the merged tree of ${due.pullRequest} at ${due.tip}`, error);
      end = { kind: 'unchecked', why: messageOf(error) };
    }
    switch (end.kind) {
      case 'stopped':
        return;
      case 'passed':
        return record(due, {});
      case 'failed':
        return record(due, { failed: end.reading });
      case 'unchecked':
        return record(due, { unchecked: reasonOf(end.why) });
      default: {
        const unhandled: never = end;
        throw new Error(`Unhandled end ${JSON.stringify(unhandled)}`);
      }
    }
  };

  return {
    due: (due) => {
      // The run underway reads this tip already.
      if (running?.due.pullRequest === due.pullRequest && running.due.tip === due.tip) return;
      queue.set(due.pullRequest, due);
    },
    poll: (signal) => {
      // The run's pull request is no longer due: a conflict, a moved branch, a merge or a close
      // ends the run, and its slot frees once it stopped.
      if (running !== undefined && !stillDue(log, running.due)) running.stop.abort();
      if (signal.aborted) return;
      freeLeftByServe(running?.due.batchId);
      if (running !== undefined) return;
      for (const [pullRequest, due] of queue) {
        if (!stillDue(log, due)) {
          queue.delete(pullRequest);
          continue;
        }
        // A run that waits for a slot stays queued; the next one may take a free slot before it.
        const { slots } = options;
        if (slots !== undefined && !takesSlot(due, slots)) continue;
        queue.delete(pullRequest);
        const stop = new AbortController();
        const ended = runOne(due, AbortSignal.any([signal, stop.signal]))
          .catch((error: unknown) => failed(`checking the merged tree of ${pullRequest}`, error))
          .finally(() => {
            // A run that serve stopped keeps its slot, which lapses with its record.
            if (!signal.aborted) release(due);
            running = undefined;
          });
        running = { due, ended, stop };
        return;
      }
    },
    settled: async () => {
      await running?.ended;
    },
  };
};
