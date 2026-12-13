# 1821. An ended batch's cleanup runs beside the tick, and an attempt start fetches once

Date: 2026-12-13 · Status: Accepted · Amends [1661](1661-serve-names-the-parts-of-a-slow-tick-and-its-live-line-says-what-the-driver-does.md) (the cleanup is no part of the tick), [0090](0090-the-push-fetches-the-base-in-a-git-directory-of-its-own.md) (the base merge after a fresh start reads the clone's base instead of fetching it)

## Context
The drive cleaned an ended batch's worktrees inside the tick, one `git worktree remove` at a time, 40 to 60 of them of about 187 MB each.
Serve's slow-loop lines of 10 to 12 December name cleanup 83 times for at least 13,127 s, 158 s on average; single cleanups took 192 to 515 s on 12 December, and while one ran no other batch started an attempt or recorded a finished one.
Every attempt start also fetched twice: `create` ran `git fetch --prune origin`, then the base merge fetched the base again into a git directory of its own (one fetch 1.3 to 1.6 s, one start of a green 21.7 s to its merged base).

## Decision
- **The drive hands an ended batch to a cleanup run that goes on beside the tick, one batch at a time, and the tick goes on at once.** The batches to clean are the ones the drive notes (the ends it reads, and a batch cleaned while a live lease kept a worktree, which is cleaned again once no lease of its is alive, but not while its own cleanup runs). A cleanup that throws is said as the batch's cleanup failing, stays in the list, and is tried again at the next drive, never twice in one. A batch leaves the list when its cleanup begins, so one that ends again while it runs is cleaned again; and the drive starts no attempt of the batch under cleanup, since a cleanup reads its claims once before it acts and would remove the branch and folder of an attempt a sent-back batch started meanwhile.
- **A restart finds the rest through the start's repair**, which already cleans the worktrees of every ended batch; nothing more is recorded.
- **Serve's stop waits for the batch under way** (`Driver.cleaning(true)`), says its line, and leaves the batches after it to the next start. `close` does the same without the wait. `foedrum brew` ends with its batch, so it waits for the whole cleanup after each tick under its live line, and a brew that ends on an error or `foedrum resume` waits for the batch under way before the driver's lock goes.
- **A cleanup's time is no part of a loop.** A cleanup ends in a tick or in the pause between two, so serve keeps its part out of every loop's parts: a cleanup of more than 60 s is its own slow loop, said and recorded after the tick it ended in, or at the stop, with the cleanup as its one part, named with its batch.
- **An attempt start fetches the base once.** After `create` fetched, the base merge reads the base's tip from the clone (`AttemptWorktrees.baseTip`, one `rev-parse` of `origin/<base>`, no fetch), once before the ledger looks at the worktree, and merges that tip. A resumed start, and a prove attempt's `fromCommit`, fetched no base, so their merge still fetches it through the push as before; so does a manager without `baseTip`.

## Consequences
- A batch's cleanup holds no other batch up; the tick's loop is as long as its own work.
- The base a fresh start merges is the clone's `origin/<base>` as the fetch of `create` left it, a ref every worktree of the clone shares, not the tip the push fetched into a git directory of its own, which ADR 0090 chose so that none of the clone's configuration takes part. The window between the fetch and the read is the start's own, and the merge's check against the tests guard reads the same tip.
- A cleanup and an attempt start run in the clone at the same time; the fetch of the start stays one at a time through the clone's fetch queue.
- Existing Brewery: nothing to change; serve's next start runs it.
