// The cleanup of ended batches' worktrees (docs/design/engine/drivers.md): one batch after another,
// beside the tick. It finds them in the events recorded since and in the ends a drive collects. The
// driver's own checks and lines come in as dependencies.

import { attemptKey } from './attempt-key.ts';
import type { Doing, DriverNotice } from './driver.ts';
import type { EventStore, LoopPart } from './event-store.ts';
import type { State } from './fold.ts';
import type { FailurePass } from './supervisor-loop.ts';
import { batchIsOver, type createWorktreeCleanup, endedBatches } from './worktree-cleanup.ts';

export interface DriverCleanupOptions {
  store: Pick<EventStore, 'currentLeases' | 'eventsAfter' | 'lastEventId'>;
  /** The folded state of every committed event. */
  state: () => State;
  clock: () => Date;
  cleanup: Pick<ReturnType<typeof createWorktreeCleanup>, 'batchEnded'>;
  /** Whether the cleanup has anything to go over: no batch is queued when it has not. */
  cleans: boolean;
  /** Whether a throw while it visited `batchId` is this driver's to say. */
  itsOwn: (batchId: string) => boolean;
  doing: (what: Doing) => void;
  report: (notice: DriverNotice) => void;
  sayFailure: (notice: Extract<DriverNotice, { kind: 'batch_failed' }>) => void;
  /** After a pass went over the batches to its end: says which recovered, of those `own` has. */
  passDone: (pass: FailurePass, own: (batchId: string) => boolean) => void;
  /** Starts timing `part` of `batchId`: the function it returns tells the time since. */
  timing: (part: LoopPart['part'], batchId: string) => () => void;
}

export const createDriverCleanup = (options: DriverCleanupOptions) => {
  const {
    store,
    state,
    clock,
    cleanup,
    cleans,
    itsOwn,
    doing,
    report,
    sayFailure,
    passDone,
    timing,
  } = options;

  // Ended batches whose worktrees the cleanup run cleans next: one at a time, beside the tick. A
  // batch stays here until its cleanup succeeded; a restart finds the rest through the start's
  // repair, which cleans every ended batch.
  const toClean = new Set<string>();
  // The batches whose cleanup threw since the drive began, which the run leaves for the next one.
  const cleanFailed = new Set<string>();
  let cleaningRun: Promise<void> | undefined;
  let cleaningNow: string | undefined;
  // Set by a stop or a close: the run ends after the batch under way.
  let stopCleaning = false;
  // Ended batches cleaned while an attempt of theirs held a live lease, which kept its worktree:
  // cleaned again once no lease of theirs is alive. A run that ends lets its lease go, but one
  // whose process died with the runner never ends, and its lease only expires.
  const cleanedLeased = new Set<string>();
  const leasedBatches = (): Set<string> =>
    new Set(
      store
        .currentLeases(clock())
        .flatMap((lease) => attemptKey.decode(lease.attemptKey)?.batchId ?? []),
    );

  const nextToClean = (): string | undefined =>
    [...toClean].find((batchId) => !cleanFailed.has(batchId));

  /** Cleans the batches of `toClean` one after another; a failed one stays for the next drive. */
  const cleanBatches = async (): Promise<void> => {
    for (;;) {
      const batchId = nextToClean();
      if (batchId === undefined) {
        passDone('cleanup', itsOwn);
        return;
      }
      if (stopCleaning) return;
      cleaningNow = batchId;
      // Taken out before the cleanup, so a batch that ends again while it runs is queued again.
      toClean.delete(batchId);
      const cleanDone = timing('cleanup', batchId);
      try {
        // Asked before the cleanup reads its claims: a lease it keeps a worktree for may expire
        // while its git steps run. The drive starts no attempt of the batch under cleanup, so
        // asking early misses no lease.
        if (leasedBatches().has(batchId)) cleanedLeased.add(batchId);
        doing({ kind: 'clean', batchId });
        report({ kind: 'cleaned', batchId, report: await cleanup.batchEnded(batchId) });
      } catch (error) {
        toClean.add(batchId);
        cleanFailed.add(batchId);
        if (itsOwn(batchId)) sayFailure({ kind: 'batch_failed', batchId, pass: 'cleanup', error });
      } finally {
        cleaningNow = undefined;
        cleanDone();
      }
    }
  };

  /** Starts the cleanup run unless one is under way: the drive goes on beside it. */
  const startCleaning = (): void => {
    if (cleaningRun !== undefined || nextToClean() === undefined) return;
    cleaningRun = cleanBatches().finally(() => {
      cleaningRun = undefined;
    });
  };

  // The events drive() has looked at for batches that ended, its own and other writers' (a
  // terminal `cancel`): their worktrees are cleaned once. The start repaired the rest.
  let seenId = store.lastEventId();
  const noteEnded = (): void => {
    const stored = store.eventsAfter(seenId);
    seenId = stored.at(-1)?.id ?? seenId;
    if (!cleans) return;
    for (const batchId of endedBatches(stored.map(({ event }) => event))) toClean.add(batchId);
  };

  return {
    /** As a drive begins: a cleanup that threw is tried again in it, never twice in one. */
    newDrive: (): void => cleanFailed.clear(),
    /** Queues `batchId` if it is over, after an end of its attempt, which held its worktree. */
    attemptEnded: (batchId: string): void => {
      if (cleans && batchIsOver(state(), batchId)) toClean.add(batchId);
    },
    /** Queues what ended, or let its last lease go, since the last call, and starts the run. */
    cleanEnded: (): void => {
      noteEnded();
      if (cleanedLeased.size > 0) {
        const leased = leasedBatches();
        for (const batchId of [...cleanedLeased]) {
          // Not while its cleanup runs: the run would end it with its own.
          if (leased.has(batchId) || batchId === cleaningNow) continue;
          cleanedLeased.delete(batchId);
          toClean.add(batchId);
        }
      }
      startCleaning();
    },
    /** Whether the cleanup of `batchId` runs now. */
    isCleaning: (batchId: string): boolean => batchId === cleaningNow,
    /** Ends the run after the batch under way. */
    stop: (): void => {
      stopCleaning = true;
    },
    /** Resolves once no cleanup run is under way. */
    settled: async (): Promise<void> => {
      while (cleaningRun !== undefined) await cleaningRun;
    },
  };
};
