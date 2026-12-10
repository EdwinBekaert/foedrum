# 1750. Forget reads the log before its write lock, and serve's startup writes wait out a busy database

Date: 2026-12-10 · Status: Accepted · Amends [0383](0383-rack-archives-finished-batches-and-deletes-old-archive-folders-and-temporary-files.md) (what `forget` does inside its transaction) and [1623](1623-no-command-holds-the-write-lock-while-it-folds-and-serve-waits-out-a-busy-database.md) (which serve writes wait out a busy database)

## Context
`forget` ran in one write transaction that read every event of the store and parsed each to find its batch (ADR 0383).
On a store of many thousands of events that holds the write lock for as long as the read takes, and a command typed meanwhile (`foedrum answer`, `retry`, `recipe`) waits the 5 s busy timeout and fails with `database is locked` (ADR 1623).
Two writes of serve were left out of ADR 1623: the alive record's retry that a stop ended still ran the tick, and the writes of serve's start (the end of a left-over wind-down, the state branch's restore and flush, the expiry of the driver's own leases) threw and ended serve when a command held the lock.

## Decision
- **`forget` reads before it locks.** It reads and parses the log, outside any transaction, and notes the ids of the events of the batches to forget and the last id it read. Inside the transaction it reads and parses only the events after that id, which another command appended meanwhile, then deletes by id. An event of a forgotten batch appended in between is still forgotten.
- **A stop that ends the alive record's retry ends the loop.** The tick does not run; the passes that waited for it are settled.
- **Serve's startup waits like its later writes.** Ending a left-over wind-down at startup goes through the same wait: one busy line, a reminder every five minutes (ADR 1640), no end of serve. So do the state branch's start (its restore and the `markPushed` of its flush) and the driver's start (the expiry of its own leases): serve runs each again whole when it gets SQLITE_BUSY. That is safe because a start that threw changed nothing in the store, and the state branch's start is the recovery of a crash between a push and its `markPushed`. A stop that ends such a wait is the stop of serve: it ends with `stopped`, not with exit code 1.

## Consequences
- The lock of a forget lasts for the deletes and the events appended since its read, whatever the size of the log.
- `forget` still reads the whole log each time it is called; rack calls it once per chunk. A cache of what was read across chunks would be a new decision.
