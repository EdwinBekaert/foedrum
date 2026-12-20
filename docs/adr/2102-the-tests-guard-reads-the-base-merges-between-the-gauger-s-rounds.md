# 2102. The tests guard reads the base merges between the Gauger's rounds

Date: 2026-12-20 · Status: Accepted · Amends [0501](0501-a-line-main-changed-through-a-base-merge-is-not-the-attempt-s-to-keep.md) (where the testsUnchanged guard looks for merges of the base: also between two rounds of the proven step, not only after its last one) and [1798a](1798a-each-round-of-the-gauger-is-read-from-its-own-start-to-its-own-tip.md) (the merges of the base are no longer read from the span's last tip alone)

## Context
ADR 0501 excuses the Gauger lines main took out through a merge of the base, and `readBaseMerges` looks for those merges on the first-parent line from the proven step's last round's tip to the attempt's tip.
Since each round of the Gauger is read from its own start to its own tip ([1798a](1798a-each-round-of-the-gauger-is-read-from-its-own-start-to-its-own-tip.md)), the commits between two rounds lie in no round.
Green merges main for an implementing attempt; when the Gauger is then sent back and runs another round, that merge lies between two rounds: in no round's diff and before the last round's tip, so the guard reads it nowhere.
The guard then charges the attempt with the lines main took out, and every later attempt fails the same way.
Brewery batch #482 (foedrum#845) failed implement more than ten times on a `});` line main had removed from a test file, while the Gauger answered each time that no change was needed.

## Decision
- `readBaseMerges` walks the first-parent line from each round's tip to where the next round started, and from the last round's tip to the attempt's tip, and reads every merge of the base it finds there as before.
- A merge inside a round is still not read: the round's own diff holds what that merge brought in.
- Which merges count as the base's is unchanged: a recorded base tip or an ancestor of one ([1798c](1798c-a-merge-is-the-base-s-only-at-a-base-tip-the-ledger-recorded.md)), and never a branch that holds a commit of the proven step.

## Consequences
- An attempt that changes no test passes after a base merge between two rounds of the Gauger that took a line out.
- Cost: one more `git rev-list` for each round after the first; a gap with no commit lists nothing.
- Code: `readBaseMerges` in `src/checks/tests-guard.ts`.
- By hand in an existing Brewery: nothing. A batch stuck in this loop goes on once a serve runs the fixed guard.
