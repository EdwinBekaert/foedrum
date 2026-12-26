// The event store: the append-only event log, leases and the idempotency ledger
// (docs/design/engine/event-store.md). Callers depend on this interface only, so the storage behind
// it can change: `better-sqlite3` is the fallback for `node:sqlite`.

import type { Event } from '../schemas/events.ts';
import type { BatchLease, EffectKey, KeptOutDoc, Lease, PushedThrough } from '../schemas/store.ts';

export type { BatchLease, EffectKey, KeptOutDoc, Lease, PushedThrough };

/** An event as stored: `id` grows with every append and is never reused. */
export interface StoredEvent {
  id: number;
  event: Event;
}

/** An event as read from the state branch, with the id it had in the store that wrote it. */
export interface LoggedEvent {
  id: number;
  event: unknown;
}

/** A batch whose pending deadline (a step's `deadlineAt` or a Conditioning `remindAt`) is due. */
export interface DueBatch {
  batchId: string;
  deadlineAt: Date;
}

/**
 * One part of a serve loop that was timed: a poll, the tick, a part of the tick (the state branch
 * flush, the ends of the attempts a drive collects), or one batch's drive, effects or cleanup.
 */
export interface LoopPart {
  part:
    | 'intake poll'
    | 'rack poll'
    | 'merged checks poll'
    | 'tick'
    | 'state branch flush'
    | 'drive'
    | 'effects'
    | 'drive ends'
    | 'cleanup';
  /** The batch a drive, effects or cleanup part was of. */
  batchId?: string;
  ms: number;
}

/** A serve loop that took longer than 60 s: when it ended, how long it took, and its slowest parts. */
export interface SlowLoop {
  at: Date;
  ms: number;
  /** At most three parts, the slowest first. */
  slowest: readonly LoopPart[];
}

/** How many commits main has beyond the commit an installed package was built from. */
export interface PackageBehind {
  commit: string;
  behind: number;
}

/** The writes of one transaction; usable only inside the `withTransaction` callback. */
export interface EventStoreTransaction {
  /** Validates and appends an event; returns its id. */
  append(event: Event): number;
  /** Creates or renews the lease of `lease.attemptKey`. */
  putLease(lease: Lease): void;
  releaseLease(attemptKey: string): void;
  /**
   * The lease of `batchId`, alive or expired, as the transaction sees it: no other writer changes
   * it before the transaction ends.
   */
  batchLease(batchId: string): BatchLease | undefined;
  /** Creates or replaces the lease of `lease.batchId`. */
  putBatchLease(lease: BatchLease): void;
  releaseBatchLease(batchId: string): void;
  /**
   * Records that a serve was alive at `at`, replacing the time recorded before: its heartbeat, which
   * `foedrum status` reads to say that no serve drives the Brewery.
   */
  putServeSeen(at: Date): void;
  /** Records the last serve loop that took long, replacing the one recorded before. */
  putSlowLoop(loop: SlowLoop): void;
  /** Records how far an installed package is behind main, replacing what was recorded before. */
  putPackageBehind(recorded: PackageBehind): void;
  /** Records an applied side effect; throws `DuplicateEffectError` when the key is already recorded. */
  recordEffect(key: EffectKey, result: unknown): void;
  /**
   * Records that the state branch has every event up to `marker.eventId`, in `marker.commit`.
   * Throws when the marker would move back or past the last event.
   */
  markPushed(marker: PushedThrough): void;
  /**
   * Keeps the text of an attempt's out doc until a flush puts it on the state branch, replacing one
   * kept for the same attempt.
   */
  keepOutDoc(doc: KeptOutDoc): void;
  /** Lets go of the kept out docs of these attempts, once a push put them on the state branch. */
  forgetOutDocs(attempts: readonly { batchId: string; stepId: string; attempt: number }[]): void;
}

export interface EventStore {
  /**
   * Runs `fn` in one write transaction: everything it writes is committed together, or rolled back
   * when it throws. `fn` must be synchronous, and transactions cannot be nested.
   */
  withTransaction<T>(fn: (tx: EventStoreTransaction) => T): T;
  /** Committed events with an id greater than `afterId`, oldest first, at most `limit`. */
  eventsAfter(afterId: number, limit?: number): StoredEvent[];
  /** Batches whose pending deadline is at or before `now`, earliest first. */
  batchesPastDeadline(now: Date): DueBatch[];
  /** Leases still alive at `now`. */
  currentLeases(now: Date): Lease[];
  /** Leases that expired at or before `now` and were not released, earliest first. */
  expiredLeases(now: Date): Lease[];
  /** Batch leases still alive at `now`, by batch id. */
  batchLeases(now: Date): BatchLease[];
  /** When a serve last recorded that it was alive, or `undefined` when none ever did. */
  serveSeen(): Date | undefined;
  /** The last serve loop that took long, or `undefined` when none did. */
  slowLoop(): SlowLoop | undefined;
  /** The count recorded for an installed package, or `undefined` when none ever was. */
  packageBehind(): PackageBehind | undefined;
  /**
   * Rebuilds an empty store from a log, since the state branch is the durable record, in one
   * transaction. Throws `ReplayError` naming the first event that cannot be appended.
   */
  replay(log: readonly unknown[]): void;
  /**
   * How many committed events have an id up to `upTo`. Fewer than a reader folded means a forget
   * took some away, whichever connection made it.
   */
  eventCount(upTo: number): number;
  /** The id of the last committed event; 0 when there is none. */
  lastEventId(): number;
  /** How far the state branch has the log, or `undefined` when nothing was ever pushed. */
  pushedThrough(): PushedThrough | undefined;
  /** The out docs kept for the state branch and not yet pushed, by attempt. */
  keptOutDocs(): KeptOutDoc[];
  /**
   * Appends events read from the state branch, keeping their ids, and marks everything up to the
   * last one pushed in `commit`, in one transaction. The ids must grow and come after
   * every stored event, and every stored event must be pushed already. Throws `ReplayError`
   * naming the first event that cannot be appended.
   */
  restore(log: readonly LoggedEvent[], commit: string): void;
  /**
   * Deletes every row of these batches, their events and the indexes kept for them, in one
   * transaction: the one exception to append-only, for rack's archive.
   */
  forget(batchIds: readonly string[]): void;
  /** How many forgets this connection made, so a fold of its events knows to start again. */
  forgotten(): number;
  /** The recorded result of a side effect, or `undefined` when it was never applied. */
  findEffect(key: EffectKey): { result: unknown } | undefined;
  close(): void;
}

/** A log that cannot be replayed; `index` is the position of the offending event in the log. */
export class ReplayError extends Error {
  readonly index: number;

  constructor(index: number, cause: unknown) {
    super(`Event ${index} of the log cannot be replayed: ${String(cause)}`, { cause });
    this.name = 'ReplayError';
    this.index = index;
  }
}

export class DuplicateEffectError extends Error {
  readonly key: EffectKey;

  constructor(key: EffectKey) {
    const of = 'stepId' in key ? `${key.batchId}/${key.stepId}#${key.attempt}` : key.batchId;
    super(`Effect ${key.effect} of ${of} was already applied`);
    this.name = 'DuplicateEffectError';
    this.key = key;
  }
}
