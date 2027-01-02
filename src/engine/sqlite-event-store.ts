// The EventStore on the built-in `node:sqlite` (docs/design/engine/event-store.md). The only module
// that imports it.

import {
  DatabaseSync,
  type DatabaseSyncOptions,
  type SQLInputValue,
  type StatementSync,
} from 'node:sqlite';
import { parseJson } from '../formats/json.ts';
import { sqliteErrorCode } from '../platform/errors.ts';
import { Event, fromStored } from '../schemas/events.ts';
import { BatchLease, KeptOutDoc, Lease, LoopParts, PushedThrough } from '../schemas/store.ts';
import { attemptKey } from './attempt-key.ts';
import { effectKey } from './effect-key.ts';
import {
  DuplicateEffectError,
  type EffectKey,
  type EventStore,
  type EventStoreTransaction,
  ReplayError,
} from './event-store.ts';
import { batchOf } from './state-branch.ts';

export interface SqliteEventStoreOptions {
  /** How long a write waits for another connection's lock before failing; default 5000 ms. */
  busyTimeoutMs?: number;
  /**
   * Opens an existing store for reading only: no journal mode change, no migration, and
   * every write fails. A store at another schema version is refused.
   */
  readOnly?: boolean;
  /** Opens the connection; defaults to `new DatabaseSync`. Tests inject one to inspect it. */
  openDatabase?: (path: string, options: DatabaseSyncOptions) => DatabaseSync;
}

// Migration n brings the database from schema version n to n + 1 (`PRAGMA user_version`).
// Times are stored as epoch milliseconds, so they compare as times whatever their ISO precision.
// `deadlines` and `effects` are indexes of the events, maintained on append (and so by `replay`).
const migrations = [
  `
  CREATE TABLE events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT NOT NULL,
    body TEXT NOT NULL
  ) STRICT;
  CREATE TRIGGER events_no_update BEFORE UPDATE ON events
    BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
  CREATE TRIGGER events_no_delete BEFORE DELETE ON events
    BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;

  -- The pending deadline of each step of a batch; step_id '' holds a Conditioning reminder.
  CREATE TABLE deadlines (
    batch_id TEXT NOT NULL,
    step_id TEXT NOT NULL,
    attempt INTEGER NOT NULL,
    deadline_at INTEGER NOT NULL,
    PRIMARY KEY (batch_id, step_id)
  ) STRICT;
  CREATE INDEX deadlines_by_time ON deadlines (deadline_at);

  CREATE TABLE leases (
    attempt_key TEXT PRIMARY KEY,
    owner TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX leases_by_expiry ON leases (expires_at);

  -- The idempotency ledger (invariant I4) is the effect.applied events; this is their UNIQUE index.
  CREATE TABLE effects (
    key TEXT NOT NULL UNIQUE,
    event_id INTEGER NOT NULL
  ) STRICT;
  CREATE TRIGGER effects_no_update BEFORE UPDATE ON effects
    BEGIN SELECT RAISE(ABORT, 'effects are append-only'); END;
  CREATE TRIGGER effects_no_delete BEFORE DELETE ON effects
    BEGIN SELECT RAISE(ABORT, 'effects are append-only'); END;
  -- The database, not a code path, keeps the index: a duplicate key fails the INSERT
  -- of its event, which leaves no row behind.
  CREATE TRIGGER events_index_effects AFTER INSERT ON events WHEN NEW.type = 'effect.applied'
    BEGIN INSERT INTO effects (key, event_id) VALUES (json_extract(NEW.body, '$.key'), NEW.id); END;
  `,
  `
  -- How far the state branch has the log: one row once something was pushed.
  CREATE TABLE pushed (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    event_id INTEGER NOT NULL,
    commit_sha TEXT NOT NULL
  ) STRICT;
  `,
  `
  -- Which driver drives each batch until when; mutable, like the attempt leases.
  CREATE TABLE batch_leases (
    batch_id TEXT PRIMARY KEY,
    owner TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  ) STRICT;
  `,
  `
  -- The out doc text of each attempt until a flush puts it on the state branch.
  CREATE TABLE out_docs (
    batch_id TEXT NOT NULL,
    step_id TEXT NOT NULL,
    attempt INTEGER NOT NULL,
    text TEXT NOT NULL,
    PRIMARY KEY (batch_id, step_id, attempt)
  ) STRICT;
  `,
  `
  -- Rack's archive deletes a batch's rows: the triggers still refuse every delete but
  -- one made while this table has its row, which forget writes and takes away in its transaction.
  CREATE TABLE forgetting (singleton INTEGER PRIMARY KEY CHECK (singleton = 1)) STRICT;
  DROP TRIGGER events_no_delete;
  CREATE TRIGGER events_no_delete BEFORE DELETE ON events
    WHEN NOT EXISTS (SELECT 1 FROM forgetting)
    BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
  DROP TRIGGER effects_no_delete;
  CREATE TRIGGER effects_no_delete BEFORE DELETE ON effects
    WHEN NOT EXISTS (SELECT 1 FROM forgetting)
    BEGIN SELECT RAISE(ABORT, 'effects are append-only'); END;
  `,
  `
  -- When a serve last recorded that it was alive: one row, mutable like the leases, no event.
  CREATE TABLE serve_seen (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    seen_at INTEGER NOT NULL
  ) STRICT;
  `,
  `
  -- The last serve loop that took longer than 60 s (#1566): one row, mutable like serve_seen, no
  -- event. The slowest parts are JSON text.
  CREATE TABLE slow_loop (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    ended_at INTEGER NOT NULL,
    ms INTEGER NOT NULL,
    slowest TEXT NOT NULL
  ) STRICT;
  `,
  `
  -- The prove attempts of one step run side by side, so each keeps its own deadline: the key gains
  -- the attempt, and proof marks the rows a later attempt of the step leaves in place.
  CREATE TABLE deadlines_by_attempt (
    batch_id TEXT NOT NULL,
    step_id TEXT NOT NULL,
    attempt INTEGER NOT NULL,
    proof INTEGER NOT NULL,
    deadline_at INTEGER NOT NULL,
    PRIMARY KEY (batch_id, step_id, attempt)
  ) STRICT;
  INSERT INTO deadlines_by_attempt (batch_id, step_id, attempt, proof, deadline_at)
    SELECT batch_id, step_id, attempt, 0, deadline_at FROM deadlines;
  DROP TABLE deadlines;
  ALTER TABLE deadlines_by_attempt RENAME TO deadlines;
  CREATE INDEX deadlines_by_time ON deadlines (deadline_at);
  `,
  `
  -- How far main is past the commit of the installed package, as serve last asked GitHub: one
  -- row, mutable like serve_seen, no event.
  CREATE TABLE package_behind (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    commit_sha TEXT NOT NULL,
    behind INTEGER NOT NULL
  ) STRICT;
  `,
  `
  -- How many forgets were made, by any connection: one row, so every process that folded the events
  -- before one knows to fold them again.
  CREATE TABLE forgets (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    made INTEGER NOT NULL
  ) STRICT;
  INSERT INTO forgets (singleton, made) VALUES (1, 0);
  `,
];

// node:sqlite reports the extended result code in `errcode`.
const SQLITE_CONSTRAINT_UNIQUE = 2067;
// The deadlines row of a batch rather than a step: its routing deadline while Ordered, or its
// Conditioning or Stuck reminder. Step ids are never empty.
const BATCH = '';

const timeOf = (date: Date, name: string): number => {
  const time = date.getTime();
  if (!Number.isFinite(time)) throw new RangeError(`${name} must be a valid date`);
  return time;
};

const rows = <T>(statement: StatementSync, ...params: SQLInputValue[]): T[] =>
  statement.all(...params) as T[];

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  typeof (value as { then?: unknown } | null)?.then === 'function';

// A body that is not JSON fails the schema like any other invalid event.
const parseStored = (id: number, body: string): Event => {
  const parsed = Event.safeParse(fromStored(parseJson(body)));
  if (!parsed.success) throw new Error(`Stored event ${id} is invalid: ${parsed.error}`);
  return parsed.data;
};

const schemaVersionOf = (db: DatabaseSync): number =>
  (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;

const migrate = (db: DatabaseSync): void => {
  const found = schemaVersionOf(db);
  if (found > migrations.length) {
    throw new Error(
      `The event store has schema version ${found}; this Foedrum knows up to ${migrations.length}`,
    );
  }
  while (schemaVersionOf(db) < migrations.length) {
    db.exec('BEGIN IMMEDIATE');
    try {
      // Read again under the write lock: another connection may have migrated meanwhile.
      const from = schemaVersionOf(db);
      if (from < migrations.length) {
        db.exec(migrations[from] as string);
        db.exec(`PRAGMA user_version = ${from + 1}`);
      }
      db.exec('COMMIT');
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }
};

/** The schema version this Foedrum reads and writes; a write open upgrades an older store to it. */
export const EVENT_STORE_VERSION = migrations.length;

/** The schema version of the store at `path`, read without changing it; throws where it is no store. */
export const eventStoreVersion = (path: string): number => {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return schemaVersionOf(db);
  } finally {
    db.close();
  }
};

/** Opens (and creates or migrates) the store at `path`; `':memory:'` for a private in-memory one. */
export const openSqliteEventStore = (
  path: string,
  options: SqliteEventStoreOptions = {},
): EventStore => {
  const {
    busyTimeoutMs = 5000,
    readOnly = false,
    openDatabase = (file, settings) => new DatabaseSync(file, settings),
  } = options;
  const db = openDatabase(path, { timeout: busyTimeoutMs, readOnly });
  try {
    if (readOnly) {
      // A reader changes nothing: a store at another version is for a Foedrum that knows it.
      const version = schemaVersionOf(db);
      if (version !== migrations.length) {
        throw new Error(
          `The event store has schema version ${version}; this Foedrum reads version ${migrations.length} only`,
        );
      }
    } else {
      db.exec('PRAGMA journal_mode = WAL');
      migrate(db);
    }
  } catch (error) {
    db.close();
    throw error;
  }

  const insertEvent = db.prepare('INSERT INTO events (type, body) VALUES (?, ?)');
  // An id from the state branch; AUTOINCREMENT continues after it.
  const insertEventWithId = db.prepare('INSERT INTO events (id, type, body) VALUES (?, ?, ?)');
  const selectLastId = db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM events');
  const selectCountUpTo = db.prepare('SELECT COUNT(*) AS n FROM events WHERE id <= ?');
  const selectPushed = db.prepare('SELECT event_id, commit_sha FROM pushed');
  const selectServeSeen = db.prepare('SELECT seen_at FROM serve_seen');
  const putServeSeen = db.prepare(
    'INSERT INTO serve_seen (singleton, seen_at) VALUES (1, ?) ' +
      'ON CONFLICT (singleton) DO UPDATE SET seen_at = excluded.seen_at',
  );
  const selectSlowLoop = db.prepare('SELECT ended_at, ms, slowest FROM slow_loop');
  const putSlowLoop = db.prepare(
    'INSERT INTO slow_loop (singleton, ended_at, ms, slowest) VALUES (1, ?, ?, ?) ' +
      'ON CONFLICT (singleton) DO UPDATE SET ended_at = excluded.ended_at, ms = excluded.ms, ' +
      'slowest = excluded.slowest',
  );
  const selectPackageBehind = db.prepare('SELECT commit_sha, behind FROM package_behind');
  const putPackageBehind = db.prepare(
    'INSERT INTO package_behind (singleton, commit_sha, behind) VALUES (1, ?, ?) ' +
      'ON CONFLICT (singleton) DO UPDATE SET commit_sha = excluded.commit_sha, behind = excluded.behind',
  );
  const putPushed = db.prepare(
    'INSERT INTO pushed (singleton, event_id, commit_sha) VALUES (1, ?, ?) ' +
      'ON CONFLICT (singleton) DO UPDATE SET event_id = excluded.event_id, commit_sha = excluded.commit_sha',
  );
  const setDeadline = db.prepare(
    'INSERT INTO deadlines (batch_id, step_id, attempt, proof, deadline_at) VALUES (?, ?, ?, 0, ?) ' +
      'ON CONFLICT (batch_id, step_id, attempt) DO UPDATE SET deadline_at = excluded.deadline_at',
  );
  const clearEarlierDeadlines = db.prepare(
    'DELETE FROM deadlines WHERE batch_id = ? AND step_id = ? AND attempt < ? AND proof = 0',
  );
  const markProof = db.prepare(
    'UPDATE deadlines SET proof = 1 WHERE batch_id = ? AND step_id = ? AND attempt = ?',
  );
  const clearDeadline = db.prepare(
    'DELETE FROM deadlines WHERE batch_id = ? AND step_id = ? AND attempt = ?',
  );
  const clearDeadlines = db.prepare('DELETE FROM deadlines WHERE batch_id = ?');
  const putLease = db.prepare(
    'INSERT INTO leases (attempt_key, owner, expires_at) VALUES (?, ?, ?) ' +
      'ON CONFLICT (attempt_key) DO UPDATE SET owner = excluded.owner, expires_at = excluded.expires_at',
  );
  const releaseLease = db.prepare('DELETE FROM leases WHERE attempt_key = ?');
  const putOutDoc = db.prepare(
    'INSERT INTO out_docs (batch_id, step_id, attempt, text) VALUES (?, ?, ?, ?) ' +
      'ON CONFLICT (batch_id, step_id, attempt) DO UPDATE SET text = excluded.text',
  );
  const deleteOutDoc = db.prepare(
    'DELETE FROM out_docs WHERE batch_id = ? AND step_id = ? AND attempt = ?',
  );
  const selectOutDocs = db.prepare(
    'SELECT batch_id, step_id, attempt, text FROM out_docs ORDER BY batch_id, step_id, attempt',
  );
  const selectEvents = db.prepare('SELECT id, body FROM events WHERE id > ? ORDER BY id LIMIT ?');
  const selectAnyEvent = db.prepare('SELECT 1 FROM events LIMIT 1');
  const selectLeaseKeys = db.prepare('SELECT attempt_key FROM leases');
  const deleteEvent = db.prepare('DELETE FROM events WHERE id = ?');
  const deleteEffectOf = db.prepare('DELETE FROM effects WHERE event_id = ?');
  const deleteOutDocsOf = db.prepare('DELETE FROM out_docs WHERE batch_id = ?');
  const selectForgets = db.prepare('SELECT made FROM forgets');
  const countForget = db.prepare('UPDATE forgets SET made = made + 1');
  // The earliest due deadline of a batch is its earliest pending deadline.
  const selectDue = db.prepare(
    'SELECT batch_id, MIN(deadline_at) AS deadline_at FROM deadlines WHERE deadline_at <= ? ' +
      'GROUP BY batch_id ORDER BY deadline_at, batch_id',
  );
  const selectLeases = db.prepare(
    'SELECT attempt_key, owner, expires_at FROM leases WHERE expires_at > ? ' +
      'ORDER BY expires_at, attempt_key',
  );
  const selectExpiredLeases = db.prepare(
    'SELECT attempt_key, owner, expires_at FROM leases WHERE expires_at <= ? ' +
      'ORDER BY expires_at, attempt_key',
  );
  const leasesFrom = (statement: StatementSync, now: Date): Lease[] =>
    rows<{ attempt_key: string; owner: string; expires_at: number }>(
      statement,
      timeOf(now, 'now'),
    ).map((row) => ({
      attemptKey: row.attempt_key,
      owner: row.owner,
      expiresAt: new Date(row.expires_at),
    }));
  type BatchLeaseRow = { batch_id: string; owner: string; expires_at: number };
  const batchLeaseOf = (row: BatchLeaseRow): BatchLease => ({
    batchId: row.batch_id,
    owner: row.owner,
    expiresAt: new Date(row.expires_at),
  });
  const putBatchLease = db.prepare(
    'INSERT INTO batch_leases (batch_id, owner, expires_at) VALUES (?, ?, ?) ' +
      'ON CONFLICT (batch_id) DO UPDATE SET owner = excluded.owner, expires_at = excluded.expires_at',
  );
  const releaseBatchLease = db.prepare('DELETE FROM batch_leases WHERE batch_id = ?');
  const selectBatchLease = db.prepare(
    'SELECT batch_id, owner, expires_at FROM batch_leases WHERE batch_id = ?',
  );
  const selectBatchLeases = db.prepare(
    'SELECT batch_id, owner, expires_at FROM batch_leases WHERE expires_at > ? ORDER BY batch_id',
  );
  const selectEffect = db.prepare(
    'SELECT events.id, events.body FROM effects JOIN events ON events.id = effects.event_id ' +
      'WHERE effects.key = ?',
  );

  /** Keeps the deadlines index up to date with an appended event. */
  const index = (event: Event): void => {
    switch (event.type) {
      case 'step.scheduled':
        // Scheduling a step ends a routing deadline or a Conditioning or Stuck reminder, and
        // replaces the step's earlier attempts, except the prove attempts that run beside it.
        clearDeadline.run(event.batchId, BATCH, 0);
        clearEarlierDeadlines.run(event.batchId, event.stepId, event.attempt);
        setDeadline.run(event.batchId, event.stepId, event.attempt, Date.parse(event.deadlineAt));
        return;
      case 'batch.ordered':
        setDeadline.run(event.batchId, BATCH, 0, Date.parse(event.routeBy));
        return;
      case 'batch.waiting':
        setDeadline.run(event.batchId, BATCH, 0, Date.parse(event.remindAt));
        return;
      case 'batch.resumed':
        // A retry of a batch Stuck on routing: Ordered again, with a new routing deadline.
        if (event.routeBy !== undefined) {
          setDeadline.run(event.batchId, BATCH, 0, Date.parse(event.routeBy));
        }
        return;
      // The on tap that follows it clears the batch's deadlines.
      case 'batch.approved':
        return;
      case 'step.finished':
        clearDeadline.run(event.batchId, event.stepId, event.attempt);
        return;
      case 'batch.stuck':
        // A Stuck batch waits for a human: its reminder replaces its steps' deadlines.
        clearDeadlines.run(event.batchId);
        setDeadline.run(event.batchId, BATCH, 0, Date.parse(event.remindAt));
        return;
      case 'batch.on_tap':
      case 'batch.cancelled':
        clearDeadlines.run(event.batchId);
        return;
      case 'effect.applied': // indexed by the events_index_effects trigger
      case 'batch.recipe_chosen':
      case 'step.started':
      case 'attempt.session':
      case 'attempt.read':
      case 'step.skipped':
      case 'input.received':
      case 'order.decomposed':
      case 'bottle.opened':
      case 'release.observed':
      case 'system.mapped':
      case 'batch.rewound':
      case 'batch.taken_over':
      case 'batch.failing':
      case 'batch.recovered':
      case 'pull_request.ended':
      case 'pull_request.base_checked':
      case 'pull_request.base_check_slot':
      case 'pull_request.pair_checked':
      case 'pull_request.checks_pending':
      case 'pull_request.checks_finished':
      case 'pull_request.reviews_read':
      case 'pull_request.checks_rerun':
      case 'pull_request.verdict_given':
      case 'pull_request.review_asked':
      case 'pull_request.review_started':
      case 'pull_request.review_ended':
      case 'pull_request.merge_after_set':
      case 'pull_request.merge_after_cleared':
      case 'pull_request.awaited_read':
      case 'pull_request.problem_decided':
      case 'pull_request.missed':
        return;
      case 'proof.chosen':
        markProof.run(event.batchId, event.stepId, event.attempt);
        return;
      case 'step.rescheduled':
        // A paused attempt's new deadline as its pause is lifted.
        setDeadline.run(event.batchId, event.stepId, event.attempt, Date.parse(event.deadlineAt));
        return;
      case 'order.paused':
      case 'order.continued':
      case 'wind_down.started':
      case 'wind_down.ended':
      case 'order.ranked':
      case 'order.approved':
      case 'order.checked':
      case 'order.kept':
      case 'proof.approved':
      case 'push.allowed':
      case 'sub_order.merged':
      case 'sub_order.dropped':
      case 'right.granted':
      case 'right.revoked':
      case 'command.refused':
      case 'barkeeper.decided':
      case 'barkeeper.picked':
      case 'barkeeper.compared':
      case 'barkeeper.noted':
      case 'hand_step.added':
      case 'hand_step.done':
      case 'helper.ran':
      case 'order.ended':
        return;
      default: {
        const unhandled: never = event;
        throw new Error(`Unhandled event ${JSON.stringify(unhandled)}`);
      }
    }
  };

  /** Appends `event`, with the given id when it comes from the state branch. */
  const append = (event: Event, key?: EffectKey, withId?: number): number => {
    const valid = Event.parse(event);
    const applied =
      valid.type === 'effect.applied' ? (key ?? effectKey.decode(valid.key)) : undefined;
    let id: number;
    try {
      const body = JSON.stringify(valid);
      const result =
        withId === undefined
          ? insertEvent.run(valid.type, body)
          : insertEventWithId.run(withId, valid.type, body);
      id = Number(result.lastInsertRowid);
    } catch (error) {
      if (applied && sqliteErrorCode(error) === SQLITE_CONSTRAINT_UNIQUE) {
        throw new DuplicateEffectError(applied);
      }
      throw error;
    }
    index(valid);
    return id;
  };

  const lastEventId = (): number => (selectLastId.get() as { id: number }).id;

  const pushedThrough = (): PushedThrough | undefined => {
    const row = selectPushed.get() as { event_id: number; commit_sha: string } | undefined;
    return row === undefined ? undefined : { eventId: row.event_id, commit: row.commit_sha };
  };

  const markPushed = (marker: PushedThrough): void => {
    const { eventId, commit } = PushedThrough.parse(marker);
    const current = pushedThrough();
    if (current !== undefined && eventId < current.eventId) {
      throw new Error(
        `The pushed-through marker cannot move back from ${current.eventId} to ${eventId}`,
      );
    }
    const last = lastEventId();
    if (eventId > last) {
      throw new Error(`Event ${eventId} cannot be pushed: the last event is ${last}`);
    }
    putPushed.run(eventId, commit);
  };

  const transaction = (): { tx: EventStoreTransaction; end: () => void } => {
    let live = true;
    const ensureLive = () => {
      if (!live) throw new Error('The transaction has ended');
    };
    const tx: EventStoreTransaction = {
      append: (event) => {
        ensureLive();
        return append(event);
      },
      putLease: (lease) => {
        ensureLive();
        // The date first, so an invalid expiry gets the store's own message.
        const expiresAt = timeOf(lease.expiresAt, 'Lease expiresAt');
        const valid = Lease.parse(lease);
        putLease.run(valid.attemptKey, valid.owner, expiresAt);
      },
      releaseLease: (attemptKey) => {
        ensureLive();
        releaseLease.run(attemptKey);
      },
      batchLease: (batchId) => {
        ensureLive();
        const row = selectBatchLease.get(batchId) as BatchLeaseRow | undefined;
        return row === undefined ? undefined : batchLeaseOf(row);
      },
      putBatchLease: (lease) => {
        ensureLive();
        const expiresAt = timeOf(lease.expiresAt, 'Batch lease expiresAt');
        const valid = BatchLease.parse(lease);
        putBatchLease.run(valid.batchId, valid.owner, expiresAt);
      },
      releaseBatchLease: (batchId) => {
        ensureLive();
        releaseBatchLease.run(batchId);
      },
      putServeSeen: (at) => {
        ensureLive();
        putServeSeen.run(timeOf(at, 'Serve seen'));
      },
      putSlowLoop: (loop) => {
        ensureLive();
        const endedAt = timeOf(loop.at, 'Slow loop at');
        // Parts are timed on the wall clock, which can step back; the read refuses a negative time.
        const slowest = loop.slowest.map((part) => ({ ...part, ms: Math.max(0, part.ms) }));
        putSlowLoop.run(endedAt, loop.ms, JSON.stringify(slowest));
      },
      putPackageBehind: ({ commit, behind }) => {
        ensureLive();
        putPackageBehind.run(commit, behind);
      },
      recordEffect: (key, result) => {
        ensureLive();
        append({ type: 'effect.applied', key: effectKey.encode(key), result: result ?? null }, key);
      },
      markPushed: (marker) => {
        ensureLive();
        markPushed(marker);
      },
      keepOutDoc: (doc) => {
        ensureLive();
        const { batchId, stepId, attempt, text } = KeptOutDoc.parse(doc);
        putOutDoc.run(batchId, stepId, attempt, text);
      },
      forgetOutDocs: (attempts) => {
        ensureLive();
        for (const { batchId, stepId, attempt } of attempts) {
          deleteOutDoc.run(batchId, stepId, attempt);
        }
      },
    };
    return {
      tx,
      end: () => {
        live = false;
      },
    };
  };

  const withTransaction = <T>(fn: (tx: EventStoreTransaction) => T): T => {
    if (db.isTransaction) throw new Error('withTransaction cannot be nested');
    db.exec('BEGIN IMMEDIATE');
    const { tx, end } = transaction();
    try {
      const result = fn(tx);
      if (isThenable(result)) {
        // Its later writes fail on the ended transaction; the caller already gets this error.
        result.then(undefined, () => {});
        throw new TypeError('The withTransaction callback must be synchronous');
      }
      db.exec('COMMIT');
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    } finally {
      end();
    }
  };

  return {
    withTransaction,

    eventsAfter: (afterId, limit = -1) =>
      rows<{ id: number; body: string }>(selectEvents, afterId, limit).map(({ id, body }) => ({
        id,
        event: parseStored(id, body),
      })),

    batchesPastDeadline: (now) =>
      rows<{ batch_id: string; deadline_at: number }>(selectDue, timeOf(now, 'now')).map((row) => ({
        batchId: row.batch_id,
        deadlineAt: new Date(row.deadline_at),
      })),

    currentLeases: (now) => leasesFrom(selectLeases, now),

    expiredLeases: (now) => leasesFrom(selectExpiredLeases, now),

    batchLeases: (now) =>
      rows<BatchLeaseRow>(selectBatchLeases, timeOf(now, 'now')).map(batchLeaseOf),

    serveSeen: () => {
      const row = selectServeSeen.get() as { seen_at: number } | undefined;
      return row === undefined ? undefined : new Date(row.seen_at);
    },

    packageBehind: () => {
      const row = selectPackageBehind.get() as { commit_sha: string; behind: number } | undefined;
      return row === undefined ? undefined : { commit: row.commit_sha, behind: row.behind };
    },

    slowLoop: () => {
      const row = selectSlowLoop.get() as
        | { ended_at: number; ms: number; slowest: string }
        | undefined;
      if (row === undefined) return undefined;
      return {
        at: new Date(row.ended_at),
        ms: row.ms,
        slowest: LoopParts.parse(parseJson(row.slowest)),
      };
    },

    replay: (log) =>
      withTransaction(() => {
        if (selectAnyEvent.get() !== undefined) throw new Error('replay needs an empty store');
        log.forEach((event, i) => {
          try {
            append(fromStored(event) as Event);
          } catch (error) {
            throw new ReplayError(i, error);
          }
        });
      }),

    // One row, whatever the count.
    eventCount: (upTo) => rows<{ n: number }>(selectCountUpTo, upTo).reduce((_, { n }) => n, 0),

    lastEventId,

    pushedThrough,

    keptOutDocs: () =>
      rows<{ batch_id: string; step_id: string; attempt: number; text: string }>(selectOutDocs).map(
        (row) => ({
          batchId: row.batch_id,
          stepId: row.step_id,
          attempt: row.attempt,
          text: row.text,
        }),
      ),

    // The log is read and parsed before the write lock is taken; inside it only the events added
    // meanwhile are, so a command typed during an archive does not wait on the whole log.
    forget: (batchIds) => {
      const gone = new Set<string>(batchIds);
      const doomed: number[] = [];
      let readThrough = 0;
      const find = (): void => {
        for (const { id, body } of rows<{ id: number; body: string }>(
          selectEvents,
          readThrough,
          -1,
        )) {
          readThrough = id;
          const batchId = batchOf(parseStored(id, body));
          if (batchId !== undefined && gone.has(batchId)) doomed.push(id);
        }
      };
      find();
      return withTransaction(() => {
        find();
        db.exec('INSERT INTO forgetting (singleton) VALUES (1)');
        for (const id of doomed) {
          deleteEffectOf.run(id);
          deleteEvent.run(id);
        }
        for (const { attempt_key } of rows<{ attempt_key: string }>(selectLeaseKeys)) {
          const ref = attemptKey.decode(attempt_key);
          if (ref !== undefined && gone.has(ref.batchId)) releaseLease.run(attempt_key);
        }
        for (const batchId of gone) {
          clearDeadlines.run(batchId);
          releaseBatchLease.run(batchId);
          deleteOutDocsOf.run(batchId);
        }
        db.exec('DELETE FROM forgetting');
        countForget.run();
      });
    },

    // One row, from the migration that made the table.
    forgotten: () => rows<{ made: number }>(selectForgets).reduce((_, { made }) => made, 0),

    restore: (log, commit) =>
      withTransaction(() => {
        let previous = lastEventId();
        const pushed = pushedThrough()?.eventId ?? 0;
        if (previous > pushed) {
          throw new Error(
            `restore needs every stored event pushed; events after ${pushed} are not pushed`,
          );
        }
        log.forEach(({ id, event }, i) => {
          try {
            if (!Number.isSafeInteger(id) || id <= previous) {
              throw new Error(`id ${id} must be an integer greater than ${previous}`);
            }
            append(event as Event, undefined, id);
          } catch (error) {
            throw new ReplayError(i, error);
          }
          previous = id;
        });
        markPushed({ eventId: previous, commit });
      }),

    findEffect: (key) => {
      const row = selectEffect.get(effectKey.encode(key)) as
        | { id: number; body: string }
        | undefined;
      if (row === undefined) return undefined;
      const event = parseStored(row.id, row.body);
      if (event.type !== 'effect.applied') {
        throw new Error(`Stored event ${row.id} is indexed as an effect but is ${event.type}`);
      }
      return { result: event.result };
    },

    close: () => db.close(),
  };
};
