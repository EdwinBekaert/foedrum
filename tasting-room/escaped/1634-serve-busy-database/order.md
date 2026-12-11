A busy event store is retried, and serve waits instead of failing

## Today

`foedrum serve` and the commands of a person (`foedrum answer`, `retry`, `rack`, and the rest) write to one SQLite event store. When one holds the write lock, another waits for the busy timeout (5 s) and fails with 'database is locked'. Rack archives old batches with `store.forget` while serve ticks.

## What to build

- A write to the store that finds it busy is retried by the one who wrote it, with a bounded wait, instead of failing the command or the tick.
- Serve's own writes (its tick, its 'seen' record for `foedrum status`, its startup writes) wait for the store when it is busy, and stop waiting when serve is told to stop (Ctrl+C).
- Rack's `forget` holds the write lock for as short a time as it can.
- The design pages for the drivers say how a busy store is retried.
- Tests of the retry and of the stop during a busy retry.
