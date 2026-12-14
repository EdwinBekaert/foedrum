# 1661. Serve names the parts of a slow tick, and its live line says what the driver does

Date: 2026-12-08 · Status: Accepted · Amends [1566](1566-serve-says-and-records-a-loop-that-took-longer-than-60-seconds.md) (the parts of a loop that serve times) and [0427](0427-foedrum-serve-keeps-a-live-line-on-a-terminal.md) (what the live line says during a tick) · Amended by [1821](1821-an-ended-batch-s-cleanup-runs-beside-the-tick-and-an-attempt-start-fetches-once.md)

## Context
Serve's slow-loop line named three parts at most: the polls, `tick` and one `drive <batch>` for each batch the driver drove.
On 2026-12-07 and 2026-12-08 loops of 103 s to 165 s named `tick` first, with every `drive` part below a poll of a few milliseconds, so the time was inside the tick and outside every `driveBatch` call.
The tick's work that no part timed: the state branch flush (`git add`, `commit` and a push of up to 120 s), both effects passes over every batch (each effect under a deadline of half a lease), the ends of the attempts a drive collects, and the worktree cleanup of each ended batch.
Serve's live line also said nothing during such a tick, because only `foedrum brew` told the live line what the driver was doing.

## Decision
- **The tick's work is timed in four more parts, the way `drive <batch>` is**: `state branch flush`, `effects <batch>` (the two passes of a tick added up), `drive ends` (the reads and records of the attempts a drive collects, all batches, the passes of a drive added up) and `cleanup <batch>`. The line and the stored row name them as they name a drive; the three slowest of a loop are still the three named.
- **`tick` stays**, as the total of what happens in it, so a loop's line says both that the tick was slow and which parts of it were.
- **The driver tells serve each part's time** through one callback, `timed`, beside `drove`; serve adds up what it is told for each part and batch in the loop underway.
- **Serve's live line says what the driver is doing**, with the words `foedrum brew` uses (the status comment, the pull request, the cleanup of a batch's worktrees, an effect's key). The words replace the attempts of each batch on the line until the tick ends. A cleanup comes after a batch ended, when serve drives no batch: the line then says the cleanup in place of `waiting for work`.

## Consequences
- The store's `slow_loop` row holds `slowest` as JSON, so no schema version changes; its reader accepts the four new names, and a row written before it reads as it did.
- Where a loop's slow part is one the driver does not time (a poll's own call, the rest of the tick), the line still names `tick` alone.
- A cleanup that throws is timed too, and an effects pass that throws.

## Alternatives considered
- **Drop `tick` once its parts are named.** A part that is not timed (the supervisor's own planning, the visibility read after the tick) would then leave a slow loop with no name at all.
- **One part for the effects of each pass.** The cause of a slow loop is the batch whose effect is slow; a batch's two passes are one batch's work, as its drives are.
