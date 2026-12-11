# 1753. A merged-tree check holds a place only while serve runs, and serve renews its heartbeat beside its loop

Date: 2026-12-11 · Status: Accepted · Amends [1376](1376-serve-and-status-say-that-no-serve-runs-and-that-the-checkout-is-behind-origin-main-and-refuse-neither.md) (serve writes its heartbeat also every 30 s beside its loop, not only at each tick) and [0539](0539-the-check-of-an-open-pull-request-s-merged-tree-takes-a-check-slot.md) (the record of a merged tree's check holds a queue place only while serve holds the Brewery)

## Context
A re-review of the pull requests that built serve's lines, its heartbeat and the check slots found eleven places where a person is told something the store does not hold: a pull request announced again after a restart, a serve that reads as stopped during a long tick, a stopped serve's `waits` record that holds back a `foedrum brew`, a cap that status counts under although serve runs with none, and more.

## Decision
- **Serve starts its announced pull requests from the ones the stored `batch.on_tap` events put on tap**, so a batch sent back to brew and put on tap again says no second `opened pull request`; one the ledger recorded but no event put on tap yet is still said.
- **A timer beside serve's loop writes the heartbeat every 30 s** (`HEARTBEAT_MS`), so a tick that outlasts the 120 s it counts for no longer reads as `serve is not running`. A write of the timer that fails, a busy database too, is lost and the next one is tried: it never retries and says no busy line, which the loop's own writes say.
- **The record of a merged tree's check holds a queue place only while serve holds the Brewery.** `foedrum status`, the watch board and a `foedrum brew` driver ask whether the Cellar's lock is held; serve counts its own. A brew's driver looks once for a tick, and a look that fails counts as serve running, said once.
- **Status tells a serve that runs with no cap from no serve** (the Cellar's lock is held and its holder file names no cap): it counts uncapped and says the cap in foedrum.jsonc applies from the next start. A holder file of a running serve that is there and does not read is refused, not counted under another cap.
- **A driver's `release()` removes its holder file, when it is still its own, before it lets the lock go**, so a restarted serve's file is never removed.
- **The idle line counts only serve's lock, or a held lock whose driver has the batch's lease.**
- **The board finds the work root once per watch** and reads only the holder file at each frame.
- **What the driver is doing names its batch**, and a live line says it only for that batch.
- **Serve's held-issues lines are rebuilt from the issues each complete pass found in its queue**; a pass that could not list every repository tells nothing of it.
- **Doctor reports an unreadable models.jsonc as a required problem**, whatever the event log's state, and names the evaluation page by its GitHub address.

## Consequences
- An issue that is closed, loses its label or is claimed elsewhere leaves serve's held-issues line at the next complete pass.
- A brew beside a running serve queues behind serve's waiting merged-tree checks; with no serve it does not.
- No event, field or schema changes.

## Alternatives considered
- **A heartbeat that is renewed by the tick only, with a longer freshness.** A stopped serve would read as running for longer.
- **A merged tree's record freed by `foedrum brew`.** A brew would write the record of another driver.
