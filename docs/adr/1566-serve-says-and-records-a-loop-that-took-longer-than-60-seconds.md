# 1566. Serve says and records a loop that took longer than 60 seconds

Date: 2026-12-06 · Status: Accepted · Amends [1376](1376-serve-and-status-say-that-no-serve-runs-and-that-the-checkout-is-behind-origin-main-and-refuse-neither.md) (`foedrum status` and `foedrum doctor` say one more thing of serve) · Amended by [1661](1661-serve-names-the-parts-of-a-slow-tick-and-its-live-line-says-what-the-driver-does.md)

## Context
`foedrum status` says `serve is not running` when serve's heartbeat is more than two minutes old ([ADR 1376](1376-serve-and-status-say-that-no-serve-runs-and-that-the-checkout-is-behind-origin-main-and-refuse-neither.md)).
Serve renews it once per loop, so the line meant one loop took over two minutes, and while a loop runs that long serve starts nothing new.
It happened four times on 2026-12-06 on the maintainer's Brewery, the later ones with the board closed, and nothing said which part of the loop blocked.
The cause is for a later issue, once a day of lines shows it; this record is the measure.

## Decision
- **Serve times each loop and its parts**: the intake poll, rack's poll, the merged checks' poll, the tick, and the drive of each batch the tick touched, the drives of one batch in a tick added up. A loop runs from its first poll to its lasting lines; the pause before the next loop is no part of it.
- **A poll is timed as the call the loop makes**: the polls return before their work ends, so what they take of the loop is the time they hold it.
- **A loop of more than 60 seconds says one line on serve's terminal**, `foedrum serve: a loop took 61 s; slowest: tick 61 s, drive 12-1 61 s, intake poll 0 s`, with its three slowest parts, the slowest first, a drive with its batch. Exactly 60 seconds is quick. Sixty seconds are half the two minutes after which status says no serve runs, so the line comes before that one.
- **It records the loop in the store**: a table of one row, `slow_loop`, with no event, lease or effect, holding when the loop ended, how long it took and its three slowest parts. The row is replaced by the next slow loop, and a quick loop writes nothing.
- **`foedrum status` and `foedrum doctor` say the last one**: `the last slow loop of serve ended 2026-12-06 15:26 UTC and took 61 s; slowest: tick 61 s, drive 12-1 60 s`, to the minute in UTC. Status says it above the batches, after the line that says no serve runs; doctor says it on a `Serve:` line and counts it no problem. The board is not changed.
- **The clock is serve's**, so a test moves it.

## Consequences
- The event store's schema is at one version more; a read-only reader at the older version is refused, as for any migration ([ADR 0030](0030-only-commands-that-change-state-are-recorded.md)).
- An existing Brewery does nothing by hand: the next `foedrum serve` or `foedrum brew` upgrades its store, and until a loop is slow, status and doctor say nothing new.
- A tick that throws the state branch's stop ends serve without a record of its loop.
- A loop that ends with serve's stop signal is recorded too, when it was slow.

## Alternatives considered
- **An event for each slow loop.** The log is append-only and replayed from the state branch; a loop's time is no fact about a batch.
- **A part's time as its promise's**: an intake pass that waits on GitHub for minutes holds no loop, so it would name a part that blocked nothing.
- **A log of every slow loop.** The question is which part blocks, which a day of serve's terminal lines answers; the row says the last one to the commands.
