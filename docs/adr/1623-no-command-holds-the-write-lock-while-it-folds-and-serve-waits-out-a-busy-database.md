# 1623. No command holds the write lock while it folds, and serve waits out a busy database

Date: 2026-12-07 · Status: Accepted · Amends [0044](0044-batch-leases-held-by-the-driver-and-one-command-log.md) (where the command log folds: before the write transaction, and inside it only what was committed since) · Amended by [1640](1640-serve-reminds-every-five-minutes-while-the-database-stays-busy.md) and [1750](1750-forget-reads-the-log-before-its-write-lock-and-serve-s-startup-writes-wait-out-a-busy-database.md)

## Context
On 2026-12-07 `foedrum serve` stopped with `foedrum serve: database is locked`; its last alive record was at 13:30 UTC, and nothing brewed for about two hours.
A person's `foedrum drop` recorded its event at 13:30:50 UTC.

The write transaction holds the store's write lock from `BEGIN IMMEDIATE` (ADR 0044), and every other writer waits at most `busyTimeoutMs`, 5 s by default, then gets SQLITE_BUSY (`errcode` 5 or an extended code with 5 in its low byte, ADR 0002).
`createCommandLog` folded the log inside that transaction, on each `issue`.
A command is a new process with a new log, so its first fold starts from the first event: `merged` and `drop` call `issue` first, and so folded the whole log (about 29,000 events) while they held the lock.
`foedrum status`, which folds the same log, took 6.7 s with serve stopped, and under load a fold passes 5 s.
Serve ended on that SQLITE_BUSY because its loop ended on any error it did not expect.
Which write held the lock at 13:30 is not proven: the timing and the code make the drop's fold the likeliest.

## Decision
- **The command log folds before its write transaction.** `issue` catches its state up first, outside the lock, so a log that never read the store folds it all without holding any writer up. Inside the transaction `state()` reads only the events committed since, as before, so a command is still decided against every committed event (ADR 0044).
- **Serve waits out a busy write.** Its own writes (the alive record, the record of a slow loop, the end of a wind-down) that get SQLITE_BUSY say so in a line, wait the interval of a pass and go again (a line each time), until they succeed or serve is stopped; a stop drops the write, and the last line then says only `stopped`. `isSqliteBusy` in `src/platform/errors.ts` tells a busy error, extended codes included. Any other error still ends serve with exit code 1. The writes of a tick and of an intake pass already report a failure and go on at the next one.
- **A command keeps the 5 s busy timeout.** With the fold outside the lock, a transaction holds it for the events committed since, the decision and the append: milliseconds. A command that still gets SQLITE_BUSY ends with the database's own message and the person runs it again; a longer wait would only hold a terminal.
- **Other long work in a transaction:** the commands that append do it through `issue` of a command log, so they fold first. `foedrum resume` claims its attempt without a command log: it folds the log once to pick its target, and its claim inside the transaction folds only the events after that read. The driver's heartbeat reads `log.state()` inside its transaction: serve's loop folds the driver's log before its first pass (`driver.state()`), so that read is a tail. I did not read every other `withTransaction` call in `src` for work beyond its writes, nor time a restarted serve's first fold.
- Readers (`status`, `status --watch`) take no write lock in WAL mode and are not touched; a command killed while it holds the lock gives it up with its process.

## Consequences
- A command's lock is held for a few milliseconds, whatever the size of the log.
- A busy database costs serve one pass, one line, no restart.
- A write that fails with SQLITE_BUSY in serve's tick is still reported as a failed tick, as before.

## Alternatives considered
- **A longer busy timeout for commands:** hides the long hold instead of ending it, and holds a terminal for it.
- **Serve retries the whole pass at the busy write:** it would run the polls and the tick again, and lose the passes that wait for the tick; a retry of the one write has no such effect.
- **A fold of the log held in a file between commands:** a second reading of the log to keep in step with it, for a lock that is no longer held for long.
