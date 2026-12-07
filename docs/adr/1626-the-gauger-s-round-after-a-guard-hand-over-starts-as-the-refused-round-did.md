# 1626. The Gauger's round after a guard hand-over starts as the refused round did

Date: 2026-12-07 · Status: Accepted · Amends [0502](0502-the-round-a-failed-check-of-green-sends-back-starts-with-a-base-merge.md) (the round the tests guard's hand-over sends to the Gauger merges the base at its start when the refused round did, where 0502 left every round another step's failure sends back at the task tree)

## Context
[ADR 0502](0502-the-round-a-failed-check-of-green-sends-back-starts-with-a-base-merge.md) makes the round green's failed check sends back merge the base at its start, so a failure only the merge causes fails where it is fixed.
When that failing test is one the batch's base holds, the Cellarman may not change it: the tests guard refuses the attempt and hands it over to the Gauger ([ADR 0528](0528-a-gauger-round-that-only-updates-tests-is-proven-by-passing-whoever-sent-it-and-the-tests-guard-hands-over-to-the-gauger.md)).
The Gauger's route is `{ from: <refused step>, why: 'failed' }`, which names the Cellarman's step, not green, so `startsWithMerge` found no merging step and started the round at the Gauger's own last commit, without the base.
The failure only exists on the merged tree: the Gauger found nothing to fix, ended done with no commit, and the batch stopped on a divergence (Brewery #215, #221).

## Decision
Decided on #1626.

- **The Gauger's round a hand-over sent starts with the base merge exactly when the refused round did.** `mergeRouteOf` takes, for such a round, the route of the refused round (`refusedRoundOf`, the place `handedBackOf` already reads), so `startsWithMerge` decides on it as it did for the Cellarman's round: green's failed check and a pull request's failed check on its merged tree merge; a failed red proof, a Taster's findings, a pull request's failed head checks and a refused first attempt, which has no route, do not.
- **The merge is the Cellarman's.** One commit of its own, an effect of the attempt in the ledger, and a conflict is kept in progress for the Gauger to resolve and commit, never aborted and never sent to the Blender ([ADR 0244](0244-a-conflict-with-the-moved-base-sends-its-batch-back-to-the-fix-step.md)). A retry of the round, or an answer to it that starts fresh, merges again.
- **The route input needs no new field.** The Gauger's route input names the base once the ledger recorded the merge, as every failed check's round does ([ADR 0502](0502-the-round-a-failed-check-of-green-sends-back-starts-with-a-base-merge.md)).
- **The round after a failed red proof stays at the task tree**, as does the Gauger's after a refused first attempt.

## Consequences
- The Gauger reads the tree the failing check ran on, so a failure only the merge causes is in its worktree. When the Gauger's success goes back to the refused step ([ADR 0552](0552-the-gauger-s-success-after-a-guard-hand-over-goes-back-along-the-refused-round-s-route.md)), that retry carries the refused round's route and merges as before; the base is already in its start, so it merges nothing new.
- The merge counts nothing apart: the hand-over and the round after it are one round of the refused round's route ([ADR 0461](0461-an-on-fail-route-counts-its-rounds-per-pass-and-a-conflict-at-a-check-step-s-base-merge-goes-back-along-it.md)).
- The tests guard reads a main-changed test line through `mergedBaseOnLine` ([ADR 0452](0452-green-starts-at-the-merged-base-and-a-merge-counts-only-on-the-heads-line.md)); the red proof's base is read the same way, so a merge commit in the Gauger's round is taken as the base, not as a change to the tests. I did not trace the red proof after the Gauger's fix end to end.
- **Migration: none.** No event changes shape.

## Alternatives considered
- **Carry green as the origin of the Gauger's route:** it changes the route's `from`, which the hand-back, the route input and the rounds count read as the refused step ([ADR 0552](0552-the-gauger-s-success-after-a-guard-hand-over-goes-back-along-the-refused-round-s-route.md)).
- **A route input that carries the failing check's output and the base it ran on:** the Gauger would see the failure but still work on a tree that lacks the base, and could not run the failing test.
- **Start the Gauger at green's merged commit:** a failed attempt's commits are not the task tree's by design, as in ADR 0502.
