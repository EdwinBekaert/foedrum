# 1798c. A merge is the base's only at a base tip the ledger recorded

Date: 2026-12-12 · Status: Accepted · Amends [0501](0501-a-line-main-changed-through-a-base-merge-is-not-the-attempt-s-to-keep.md) (which merge the testsUnchanged guard reads as the base's: no longer one whose second parent holds none of the proven step's commits)

## Context
ADR 0501 takes a merge on the Gauger's line for the base's when its second parent holds none of the proven step's commits, and leaves out of the count the Gauger lines main took out through it.
A brewer picks that second parent: a branch of its own, grown from before the Gauger's first commit, passes the test, so a test line it rewrote there and merged back was excused as main's.
The engine records, for each merge of the base it makes, the base tip it merged (`MergeResult.base`); a brewer cannot write that record. A merge the engine finds already in a worktree, as a resumed routed fix's may hold, is recorded only when the base tip the engine fetched holds what it merged: a merge the brewer made of its own branch is aborted when in progress, and found as no base merge when done (`baseMergeTarget`, src/engine/base-merge.ts).

## Decision
- `readBaseMerges` reads a merge as the base's only when its second parent is a base tip the ledger recorded for the batch, under any step and attempt, or an ancestor of one (`git merge-base --is-ancestor` of the second parent and each recorded tip, under the guard's 10 s deadline). A merge that fails it is not read: nothing of it is excused, so a Gauger line it dropped is the attempt's loss.
- The test of ADR 0501 stays beside it: a second parent that holds a commit of the proven step is no merge of the base either, and is not asked about the recorded tips.
- A recorded tip counts whatever its merge came to (a commit, a kept conflict or a conflict left), since each names a tip the engine fetched.

## Consequences
- An attempt after a recorded merge of the base that rewrote Gauger lines, and changing no test, passes, as before.
- A merge of a brewer's own branch, or of a commit no recorded tip holds, excuses nothing.
- Cost: per merge of the base's candidate on the line, one more `git merge-base --is-ancestor` for each recorded tip until one holds it; an unrecorded merge costs no read of its sides.
- Code: `readBaseMerges` and `guardTests` in `src/checks/tests-guard.ts`.
- By hand in an existing Brewery: nothing.
