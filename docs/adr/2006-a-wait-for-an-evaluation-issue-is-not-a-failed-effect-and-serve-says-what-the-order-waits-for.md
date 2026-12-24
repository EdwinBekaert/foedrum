# 2006. A wait for an evaluation issue is not a failed effect, and serve says what the order waits for

Date: 2026-12-19 · Status: Accepted · Amends [1896](1896-a-change-of-text-and-code-stops-before-its-pull-request-and-may-hand-its-text-to-split-batch.md) (the driver no longer reports the wait as a failing effect, and a batch that waits is not marked as failing) and [0335](0335-a-batch-that-keeps-failing-is-marked-after-an-hour-and-stuck-when-a-reading-hides-its-deadline.md) (the throw of this wait does not count toward the mark) · Amended by [2049](2049-a-wait-for-an-evaluation-ends-without-a-merge-and-does-not-count-against-the-step-s-deadline.md)

## Context
Under ADR 1896 the wait is an effect that throws while the evaluation issue is open.
The driver took the throw for a failure: serve printed `the effect … failed`, the batch was marked as failing after an hour, and serve's live line showed `open-pull-request` as a running step with its timer.
The wait is a person's, and nothing is wrong while it lasts.

## Decision
- **Its own throw.** The wait effect throws `AwaitsEvaluation`, which names the issue. Nothing is recorded in the ledger, so the key is due again at the next pass, as before.
- **Not a failure.** The driver reports no `effect_failed` for it and does not count it toward the failing mark. Any other throw of that effect, such as a read of GitHub that fails, is a failed effect and counts.
- **Said once.** The driver reports `waiting_for_evaluation` when the wait starts and keeps the wait in its memory while the effect's key stays due, so later passes say nothing, a pass that could not read the issue included.
- **On the live line.** Serve's line of the batch says `waits for #<n>` in place of its step and what the driver does for it.
- **The deadline** stays the open-pull-request step's, as ADR 1896 says.

## Consequences
- The wait is in the driver's memory only: a restarted serve says it once more, and until its first pass over the batch its live line shows the running step.
- A wait that ends at the deadline and is taken up again by `foedrum retry` is said again.
- `foedrum brew`, `foedrum resume` and the commands that apply a batch's effects at once print the same wait in one line.
- `foedrum brew`'s live line and `foedrum status` still show the running step.

## Alternatives considered
- **An event that records the wait.** It would survive a restart, but the wait is already read again at every pass, and a new event type adds to the log only for display.
- **The wait effect returns a value while the issue is open.** A recorded result is never applied again, so the order would not go on when the issue closes.
