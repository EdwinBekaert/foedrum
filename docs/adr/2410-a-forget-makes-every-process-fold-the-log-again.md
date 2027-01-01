# 2410. A forget makes every process fold the log again

Date: 2026-12-31 · Status: Accepted · Amends [0383](0383-rack-archives-finished-batches-and-deletes-old-archive-folders-and-temporary-files.md) (a second process no longer keeps its fold of an archived batch until it restarts)

## Context

Rack's archive deletes a batch's events, and the command log folds again once `forgotten()` changed.
That number counted the forgets of one connection.
ADR 0383 left a second process with a stale fold, since a `foedrum brew` drives only its own batch.
The other way round it does harm: when `foedrum brew` runs the archive while `foedrum serve` runs, serve keeps the archived batch.
Its ledger rows are gone, so its effects read as due again and fail at every tick, and after an hour serve appends `batch.failing` for a batch with no `batch.ordered`.
No process can fold that log from then on, and the log is append-only.

## Decision

- The store keeps the number of forgets in a table of one row, `forgets`, which `forget` raises in its own transaction. `forgotten()` reads it, so it counts the forgets of every connection.
- The command log is unchanged: it compares that number at each read of the state, those inside the write transaction of a command included. A forget that lands before the transaction is seen there, and the command is decided without the batch.

## Consequences

- An archived batch leaves the state of every running process at its next read.
- Each read of the state costs one more read of one row.
- **Migration:** none by hand. The store migrates itself to version 10 when a command opens it to write. A process of an older Foedrum still running then must be started again, as after any change of the store's version.
- A log that already holds an event of an archived batch is not repaired.

## Alternatives considered

- **Count the events up to the last one folded at each read, as the watch board does**: no new table, but the count reads the whole index, about 4.5 ms on 100,000 events, and a tick reads the state hundreds of times, some inside the write lock.
- **Refuse an event of an unknown batch at the append**: the log stays readable, but serve would go on trying the archived batch's effects at every tick.
- **Let only serve run the archive**: a person's `foedrum brew` on the cleanup issue would stop working.
