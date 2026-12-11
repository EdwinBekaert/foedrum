Serve survives a busy event store, and no command holds the write lock while it folds the whole log
## Today

On 2026-12-07 serve stopped with `foedrum serve: database is locked`. Its heartbeat was last seen at 13:30 UTC; a person's `foedrum drop 148` recorded `sub_order.dropped` at 13:30:50 UTC. Nothing brewed for about two hours until serve was started again.

What the code shows (read):
- A write transaction holds the store's write lock from `BEGIN IMMEDIATE` (`src/engine/sqlite-event-store.ts:534-552`); every other writer waits at most `busyTimeoutMs`, 5,000 ms by default (`sqlite-event-store.ts:212-216`), then gets SQLITE_BUSY.
- Transactions are synchronous, so no network call runs inside one. But a CLI command's command log starts from an empty fold (`src/engine/command-log.ts:43`), and `issue` folds every stored event inside its `BEGIN IMMEDIATE` transaction (`command-log.ts:62-79`). `merged` and `drop` call `log.issue` first (`src/cli/commands.ts:1310-1327`, `1343-1352`), so their first fold of the whole log, about 29,000 events today, runs while they hold the write lock. Commands through `changeBrewery` may read `log.state()` before `issue` (`commands.ts:311`), which folds outside the lock.
- `foedrum status`, which folds the same log, took 6.7 s on the Brewery's laptop with serve stopped (ran). Under load a fold inside the lock can pass 5 s.
- Serve turns any error its loop does not expect into a line and exit code 1 (`src/cli/serve.ts:599-606`), so one SQLITE_BUSY ends serve.

Whether the drop's fold is what held the lock at 13:30 is not proven; the timing and the code make it the likeliest cause.

## What to build

- [ ] **No command holds the write lock for long.** A command folds the log before it begins its write transaction, and inside it reads only the events committed since (the fold already catches up from `lastId`). Check every command that writes (`merged`, `drop`, `rank`, `answer`, `retry`, `rewind`, `recipe`, `pause`, `continue`, the effects driver of `apply-effects.ts`) and serve's own transactions for any other long work inside `BEGIN IMMEDIATE`.
- [ ] **Serve survives a busy database.** A write that gets SQLITE_BUSY makes serve wait and try the pass again, saying so in one line, instead of exiting. A red test on a fake store whose write throws SQLITE_BUSY once: serve goes on and the next pass writes.
- [ ] Check whether a command should wait longer than 5 s for serve's lock, or say plainly that serve holds it and try again.
- [ ] A new ADR, its number this issue's.

Side paths to walk: two commands at once; serve's own long transaction (a tick that folds after a restart); a command killed while it holds the lock (SQLite releases it with the process); `foedrum status --watch` and the read-only readers (WAL: a reader takes no write lock).

Size: about 200–350 lines (a guess), plus half again for review rounds. Recipe: deep-brew.

Existing Brewery: nothing by hand.

