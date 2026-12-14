# 0502. The round a failed check of green sends back starts with a base merge

Date: 2026-12-02 · Status: Accepted · Amends [0164](0164-a-batch-merges-its-base-before-its-last-check.md) (the round green's `onFail` route schedules for a failed check merges the base at its start, as the round after green's conflict does) and [0461](0461-an-on-fail-route-counts-its-rounds-per-pass-and-a-conflict-at-a-check-step-s-base-merge-goes-back-along-it.md) (the routed start merge is no longer only for a conflict's round) · Amended by [1626](1626-the-gauger-s-round-after-a-guard-hand-over-starts-as-the-refused-round-did.md)

## Context
[ADR 0164](0164-a-batch-merges-its-base-before-its-last-check.md) merges the base before green's checks, and says each attempt merges again: the round after `onFail` starts at the task tree, which holds no merge, since a failed attempt's commits are not the task tree's.
Only the round after green's conflict ([ADR 0461](0461-an-on-fail-route-counts-its-rounds-per-pass-and-a-conflict-at-a-check-step-s-base-merge-goes-back-along-it.md)) and the one after a pull request's failure on its merged tree ([ADR 0226](0226-a-failing-check-on-the-merged-tree-sends-its-batch-back-to-the-fix-step.md)) merged the base at their start.
So a failure that only the merge causes passed in the Cellarman's worktree: it found nothing to fix, ended done with no commit, and the batch stopped on a divergence.
Seen on Brewery #63 (foedrum#1233, 2026-11-30): green failed "says in one sentence what happened, with its step and why" on the merged tree, since main had removed the turn count from a stall; the Cellarman's round, without the merge, ran the test, saw it pass, and changed nothing.

## Decision
Decided on #1307.

- **A round green's `onFail` route schedules for a failed check merges the base at its start.** `mergeRouteOf` names every `failed` route, whatever its cause, and the driver starts the round with the merge when the route has a cause or when the check that failed is the recipe's step that merges the base (`mergesBase`), as for the round after a conflict or after a pull request's failure on its merged tree. The round another check's failure sends back, such as the Gauger's after a failed red proof, starts at the task tree as before. The merge is the one of ADR 0164 and ADR 0244: the base as the remote has it then, one commit of its own, an effect of the attempt in the ledger; a conflict it makes is kept in progress for the Cellarman to resolve and commit, never aborted. A retry of the round, or an answer to it that starts fresh, starts the same way (`roundRouteOf`).
- **The route input names the base.** After the failed check's reading, it says what became of the base at the round's start: that the base at its tip merged into the worktree without a conflict, or is in it already. A round whose start merge the ledger recorded no merge for says nothing of one.
- **Green's conflict stays as ADR 0461 has it.** Its route carries its cause, and its round resolves the conflict it kept.
- **The Cellarman's commits come after the merge**, so the Gauger's tests guard reads a main-changed test line through `mergedBaseOnLine` ([ADR 0452](0452-green-starts-at-the-merged-base-and-a-merge-counts-only-on-the-heads-line.md)) as for any merged round.

## Consequences
- A failure only the merge causes fails in the Cellarman's worktree, where it is fixed; the Cellarman looks at what main changed when the failing test is not the batch's own change.
- A failure of the batch's own code reaches the Cellarman as before, on a tree that also holds the base.
- Every round after a failed check fetches the base once more.
- **Migration: none.** No event changes shape.

## Alternatives considered
- **Start the attempt at green's merged commit (`attemptStart`):** a failed attempt's commits, its merge among them, are not the task tree's by design (ADR 0066), and the round would depend on a branch that may be gone.
- **A new `cause` on the route:** the route's kind already says it is green's check, and the merged base is in the ledger.
