# 2124b. A Gauger round is read without what a merge of the base brought in

Date: 2026-12-22 · Status: Accepted · Amends [1798a](1798a-each-round-of-the-gauger-is-read-from-its-own-start-to-its-own-tip.md) (the red proof reads a round's range as the stretches between merges), [0474](0474-a-gauger-round-the-cellarman-sent-back-that-only-updates-older-tests-is-proven-by-passing.md) (a round's own change starts past a merge at its start) and [2009](2009-a-sent-back-gauger-round-may-update-a-test-file-any-step-of-the-batch-added-before-it-started.md) (the files held at the round's start are read past that merge) · Amended by [2148c](2148c-the-red-step-s-test-files-leave-out-what-a-merge-of-the-base-brought-in.md)

## Context
A Gauger round can start with a merge of the base, which lies between the commit its worktree started at and its tip.
Read as one range, what the base gained counts as the round's change, so a round that only updates an older test reads as one that changes code, and is asked for a failing test.

## Decision
- When the ledger records a merge of the base before an attempt of the proven step as made (merged, or kept in progress for the brewer), the red proof reads each of the step's ranges as the stretches between the merges on the first-parent line, as the tests guard reads an attempt's own commits.
- The round's own change, the first round's and the earlier rounds' additions are all read so, and so is the step's whole change.
- The round's start, where the proof lists the files held and reads the files for an unplaced test, is where its first stretch begins: the merge, for a round that merged at its start.
- With no such merge recorded, each range is read whole and no first-parent line is walked.

## Consequences
- What a brewer writes to conclude a conflicting merge is in the merge commit, so the red proof does not read it as the round's change.
- A first-parent line git cannot read blocks the red proof on its environment.
- By hand in an existing Brewery: nothing.
- Code: `readOwn` in `src/checks/mapped-proof.ts` and `stretches` in `src/checks/tests-guard.ts`.
- Design: [the red proof](../design/checks/red-proof.md).
