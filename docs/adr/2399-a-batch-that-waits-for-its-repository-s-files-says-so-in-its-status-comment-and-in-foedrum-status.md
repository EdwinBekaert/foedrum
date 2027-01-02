# 2399. A batch that waits for its repository's files says so in its status comment and in foedrum status

Date: 2027-01-02 · Status: Accepted · Amends [0522](0522-a-driver-reuses-what-it-worked-out-from-a-state-it-reads-again.md) (a state read again is rendered again once the reason its batch waits for files changes) and [2269e](2269e-a-repository-s-own-files-count-for-its-orders-at-the-commit-its-batch-records.md) (a driver applies the status comment of a batch it lets be for unreadable files, and `foedrum status` says why it waits) and [0335](0335-a-batch-that-keeps-failing-is-marked-after-an-hour-and-stuck-when-a-reading-hides-its-deadline.md) (a waiting batch's clean pass says no recovery, but for the cleanup and the stops of runs)

## Context

A batch whose repository's own files cannot be read waits (ADR 2269e).
Only the output of `foedrum serve`, `brew` and `resume` said why, so whoever read the Brewery issue or ran `foedrum status` saw a batch that did nothing, with no reason.
No event records the wait: the failed read is kept in memory.

## Decision

- **The status comment says it.** While the latest read of a batch's files failed, its comment holds a line with the commit and the reason.
  The reason is treated as the other model and person text of the comment is, secrets left out and the text cut.
- **The driver still lets the batch be, but for that comment.** It applies the status comment's effect and no other: no action, no deadline, no record (`waiting`, `src/engine/driver.ts`).
  It renews or takes the batch's lease to do so, without holding the batch, so a lease it took free lapses.
  It does this only for a batch it holds or may take.
- **The comment follows the reason with no event.** A rendered revision is reused for a state only while the reason is the same.
- **An end is held back.** A batch that ended while it waits gets no new revision until a read succeeds: what its end opens is due only until the comment shows that end.
- **Waiting is no recovery.** A waiting batch's pass leaves out the work that threw, so a clean one says no `batch_recovered`.
  The cleanup and the stops of runs leave nothing out, so they do say it.
- **`foedrum status` reads the files itself**, for each batch it lists that is not done, and puts the reason on that batch's row, for all batches and for one order.
  A read that fails, or settings that do not load, never fail the command.

## Consequences

- The line goes at the next revision after a read succeeds.
- `foedrum status` reads the clones of the repositories, fetching nothing.
- The `--watch` board reads no files, so it does not show the wait.
- The reason is git's first line, and it now reaches the Brewery issue.

## Alternatives considered

- **Record the wait as an event.** Each change of a read would be written to the log, for something a restart reads again anyway.
- **Let the driver hold the batch and skip its steps.** Every path that starts, expires or records would need the same test, where one pass over one effect needs none.
