# 1523. The status board folds only the new events and reads the Brewery's files once

Date: 2026-12-06 · Status: Accepted · Amends [0188](0188-foedrum-status-watch-redraws-a-board-of-the-live-batches.md) (what the board reads each second: the events after the last it folded, not the whole log)

## Context
ADR 0188 has `foedrum status --watch` read the store "folded afresh" each second, on the premise that a Brewery's log is small and the fold costs milliseconds. Since ADR 1399, each frame also loads the Brewery's recipe, brewer and lens files and reads `foedrum.jsonc` to count the check slots.

On the maintainer's Brewery on 2026-12-06 (more than 21,000 events, 101 finished batches) the board took 8.6 s of CPU in 10 s, against 855 s for serve in the same time. With two greens and a merged-tree run on the same laptop, the greens took 16 to 20 minutes and serve's heartbeat lagged past ADR 1376's two minutes, so `status` said "serve is not active" while it ran. The premise of ADR 0188 no longer holds: the log grows with every batch, and the board paid for all of it each second.

## Decision
- **The board keeps the state it folded.** Each frame reads `eventsAfter(<last id folded>)` and folds those events onto the state it holds, as the driver's command log does (ADR 0383). The first frame reads from 0. A frame whose read fails leaves the state as it was, so the next one folds each event once.
- **A forget makes it fold again from the first.** Rack's archive deletes a batch's rows (ADR 0383) in serve's process, not the board's, so the connection's own `forgotten()` count cannot tell. The store answers `eventCount(upTo)`, how many committed events have an id up to `upTo`; the board holds how many it folded up to its last id, and when the store holds fewer it folds from 0. Ids are never reused, so no event is added below the last id: only a forget lowers the count.
- **The Brewery's files are read once per watch.** `foedrum.jsonc`, the recipes and the brewers are read at the first frame that counts slots and not again, so a change to them reaches a board only in a new `--watch`. A read that fails is tried again at the next frame. The holder file the running serve wrote is still read each frame, since a serve started during the watch changes the cap (ADR 1399). The slots are counted as ADR 1399 counts them.
- **The store is opened once per watch,** read-only, at the first frame that finds it, and closed when the watch ends. The leases are read each frame, since they lapse by the clock.
- The plain `foedrum status` is unchanged: it folds the whole log once per run.

## Consequences
- A frame reads the events written since the last one, a count over the ids up to the last one and the leases: the cost no longer grows with the log.
- The board does not show an edit to `foedrum.jsonc`, a recipe or a brewer made while it runs. Restarting `--watch` does.
- An existing Brewery has nothing to do by hand: no file, schema or setting changes, and a `--watch` already running keeps its old reads until the person starts it again.
- `EventStore` has one more read, `eventCount`.

## Alternatives considered
- **Compare the last id with `lastEventId()`:** rejected. A forget of a batch whose events are all older than the last one leaves the last id as it was, so the board would keep the forgotten batch.
- **A forget counter in the store's file:** rejected. It needs a schema migration, which a read-only reader refuses to run and an older store refuses to open without.
- **Read the files again only when one changed:** deferred. The loader has no change marker, and a watch lasts as long as a person looks at it.
