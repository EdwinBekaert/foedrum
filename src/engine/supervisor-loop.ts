// The supervisor's thin shell: one tick, which the commands that run the driver call on their own
// interval. It reads the store, asks the core (supervisor.ts) for
// commands, has the command log decide and append them, releases expired leases and retries the
// state branch's flush. The clock and store are injected.

import { messageOf } from '../platform/errors.ts';
import { type AttemptRef, attemptKey } from './attempt-key.ts';
import type { CheckSlots, Starts } from './check-slots.ts';
import { createCommandLog, defaultReminderMs, defaultRoutingMs } from './command-log.ts';
import type { EngineCommand } from './decide.ts';
import type { EventStore, Lease } from './event-store.ts';
import type { Recipes } from './recipes.ts';
import type { Repositories } from './shelf.ts';
import { StateBranchStopError } from './state-branch.ts';
import type { FlushResult, StateBranch } from './state-branch-git.ts';
import { type FlushWatch, type ProgressSource, planTick, watchFlush } from './supervisor.ts';

/** The passes over the batches in a driver's tick that one batch can fail in. */
export type FailurePass = 'supervisor' | 'runs' | 'drive' | 'cleanup';

/** What the supervisor reports instead of failing: it keeps running. */
export type Notice =
  /**
   * decide refused a command of the tick: another writer changed the batch after the tick read the
   * store, or the core and decide disagree, which is a bug.
   */
  | { kind: 'refused'; command: EngineCommand; reason: string }
  /**
   * Deciding or appending a command threw; the tick goes on with the other commands. A driver also
   * reports a finish it recorded this way when the read of the state after it throws.
   */
  | { kind: 'command_failed'; command: EngineCommand; error: unknown }
  /**
   * One batch threw outside any one command, in the named pass over the batches: the others go on,
   * and the next tick tries it again.
   */
  | { kind: 'batch_failed'; batchId: string; pass: FailurePass; error: unknown }
  /** The flush of the state branch failed; the next tick retries it. */
  | { kind: 'flush_failed'; reason: string }
  /** The flushes have failed since `since`, for longer than the flush deadline. */
  | { kind: 'flush_overdue'; since: Date }
  /** A tick threw; the next tick runs anyway. */
  | { kind: 'tick_failed'; error: unknown };

export interface SupervisorOptions {
  store: EventStore;
  stateBranch: Pick<StateBranch, 'flush'>;
  recipes: Recipes;
  /** The Brewery's repositories, read at every tick and command. */
  repositories?: Repositories | undefined;
  /** The Brewery, `owner/name`, by which the end of an order is known by each name of its ticket. */
  brewery?: string | undefined;
  progress: ProgressSource;
  clock: () => Date;
  /** Time between Conditioning and Stuck reminders; default 2 days (architecture §4.3). */
  reminderMs?: number;
  /** How long an Ordered batch may wait to be routed; default 1 hour. */
  routingMs?: number;
  /** How long flushes may fail before the supervisor reports it; default 10 minutes. */
  flushDeadlineMs?: number;
  report?: (notice: Notice) => void;
  /**
   * Whether the supervisor acts on a batch now: a driver's own batches and the free ones, never one
   * another driver holds. Default every batch.
   */
  acts?: (batchId: string) => boolean;
  /**
   * The open-order limit a continued order waits for a slot under. Default none. Read at every tick,
   * as `checkSlots`.
   */
  openOrders?: number;
  /**
   * The Brewery's cap on check steps, if it sets one: a check that waits for it does not expire. Read
   * at every tick, so a getter follows a cap that changes.
   */
  checkSlots?: CheckSlots | undefined;
  /** Whether the driver gave a check its slot already. */
  slotGiven?: (ref: AttemptRef) => boolean;
  /** Whether a driver would start a scheduled attempt. */
  starts?: Starts;
  /** Whether this driver's start expired the lease: its attempt is lost, never expired. */
  expiredAtStart?: (lease: Lease) => boolean;
}

export interface TickReport {
  /** The events the tick appended. */
  appended: number;
  flush: FlushResult;
}

export interface Supervisor {
  /** Runs one tick. Rejects with `StateBranchStopError` when the engine must stop. */
  tick(): Promise<TickReport>;
}

export const createSupervisor = (options: SupervisorOptions): Supervisor => {
  const {
    store,
    stateBranch,
    recipes,
    progress,
    clock,
    reminderMs = defaultReminderMs,
    routingMs = defaultRoutingMs,
    flushDeadlineMs = 10 * 60_000,
    report: reportTo = () => {},
    acts = () => true,
  } = options;
  // A report that throws must not stop the supervisor: deadlines and reminders still need it.
  const report = (notice: Notice): void => {
    try {
      reportTo(notice);
    } catch {}
  };
  // Every command is decided against the events committed when it is appended, also those another
  // writer appended after the tick read the store.
  const log = createCommandLog({
    store,
    recipes,
    brewery: options.brewery,
    reminderMs,
    routingMs,
    get repositories() {
      return options.repositories;
    },
  });
  let watch: FlushWatch;

  const flush = async (now: Date): Promise<FlushResult> => {
    let result: FlushResult;
    try {
      result = await stateBranch.flush();
    } catch (error) {
      if (error instanceof StateBranchStopError) throw error;
      result = { kind: 'failed', reason: messageOf(error) };
    }
    if (result.kind === 'failed') report({ kind: 'flush_failed', reason: result.reason });
    const watched = watchFlush(watch, result.kind, now, flushDeadlineMs);
    watch = watched.watch;
    if (watched.overdueSince !== undefined) {
      report({ kind: 'flush_overdue', since: watched.overdueSince });
    }
    return result;
  };

  /** Decides `command` and appends its events in a transaction of its own; undefined when it threw. */
  const apply = (command: EngineCommand, now: Date): number | undefined => {
    try {
      const decision = log.issue(command, now);
      if (decision.kind === 'refused') {
        report({ kind: 'refused', command, reason: decision.reason });
        return 0;
      }
      return decision.events.length;
    } catch (error) {
      // One broken command must not keep the other batches from their deadlines (I5).
      report({ kind: 'command_failed', command, error });
      return undefined;
    }
  };

  // One tick at a time, whoever starts it: a tick waits for the one in flight.
  let inFlight: Promise<unknown> = Promise.resolve();
  const tick = (): Promise<TickReport> => {
    const next = inFlight.then(tickNow, tickNow);
    inFlight = next.catch(() => {});
    return next;
  };

  const tickNow = async (): Promise<TickReport> => {
    const now = clock();
    let appended = 0;
    let failure: { error: unknown } | undefined;
    try {
      // Another driver's batches are its own supervisor's: their deadlines and leases stay as they are.
      const {
        commands,
        releaseLeases,
        failed = [],
      } = planTick({
        state: log.state(),
        due: store.batchesPastDeadline(now).filter(({ batchId }) => acts(batchId)),
        expiredLeases: store.expiredLeases(now).filter((lease) => {
          const ref = attemptKey.decode(lease.attemptKey);
          return ref === undefined || acts(ref.batchId);
        }),
        progress,
        recipes,
        repositories: options.repositories,
        now,
        ...(options.openOrders === undefined ? {} : { openOrders: options.openOrders }),
        ...(options.checkSlots === undefined ? {} : { checkSlots: options.checkSlots }),
        ...(options.slotGiven === undefined ? {} : { slotGiven: options.slotGiven }),
        ...(options.starts === undefined ? {} : { starts: options.starts }),
        ...(options.expiredAtStart === undefined ? {} : { expiredAtStart: options.expiredAtStart }),
      });
      // Another driver's batch is its own supervisor's to say.
      for (const { batchId, error } of failed) {
        if (acts(batchId)) report({ kind: 'batch_failed', batchId, pass: 'supervisor', error });
      }
      // A lost attempt whose lose threw keeps its lease, or it would wait out its deadline with none.
      const unlost = new Set<string>();
      for (const command of commands) {
        if (!acts(command.batchId)) continue;
        const events = apply(command, now);
        appended += events ?? 0;
        if (events === undefined && command.kind === 'lose') unlost.add(attemptKey.encode(command));
      }
      const released = releaseLeases.filter((key) => !unlost.has(key));
      if (released.length > 0) {
        store.withTransaction((tx) => {
          for (const key of released) tx.releaseLease(key);
        });
      }
    } catch (error) {
      failure = { error };
    }
    // Unpushed events never wait for a tick that works.
    const flushed = await flush(now);
    if (failure !== undefined) throw failure.error;
    return { appended, flush: flushed };
  };

  return { tick };
};
