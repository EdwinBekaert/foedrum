# 1798a. Each round of the Gauger is read from its own start to its own tip

Date: 2026-12-12 · Status: Accepted · Amends [0478](0478-a-step-s-commits-end-at-the-tip-its-attempt-recorded-when-it-finished.md) (`stepCommits` is one range per round), [0495](0495-a-step-s-commits-before-a-rewind-end-where-the-rewind-put-the-batch.md) (which rounds a rewind leaves, and where) and [0358](0358-an-older-test-changes-only-in-the-gauger-s-red-commit.md) (the red proof and `testsUnchanged` no longer read the rounds as one change)

## Context
`stepCommits` gave one range, from where the Gauger's first attempt started to the tip of its latest success.
When the Cellarman's code lies between two rounds (a findings route or a rewind to the Gauger sent the second), that range holds the code too.
The red proof then took the Cellarman's test files and lines for the Gauger's, and the guard demanded them of every later attempt.
That reaches every test-first batch with a second Gauger round.

## Decision
- `stepCommits` gives one range for each round of the step that succeeded: from the commit the round's worktree started at (a retry or an answer is the round it follows) to the tip it recorded.
- A round the batch ran again from the same commit is left out with the rounds after it, whichever rewind caused it, so a second rewind does not bring back what the first dropped.
- After a rewind, the rounds of the run before it that started at or after the first attempt that started where the rewind put the batch are left out; no range runs backwards.
- When no attempt of the run before started there, the commit lies inside the last of its rounds, which ends there (ADR 0495), unless it is the tip another attempt recorded: that commit ends the attempt's code, outside every round.
- The red proof, the tests guard, `redTestFiles`, the narrowed green, the kept-tests reader and `gaugerFixes` read the rounds one after the other (`readRounds`); where one commit is wanted, the first round's start and the last round's tip (`spanOf`) serve: the maps, the merges of the base, the file at the proven step's start.
- A file two rounds changed holds the added lines of both for the skip check and for the lines a Taster's findings keep, and a path a later round deleted is no kept path.

## Consequences
- A commit a person names inside the Cellarman's code, which no attempt recorded as its tip, is read as inside the last round, as it was before this record: that round's range then holds the code up to it.
- Only the latest rewind cuts a round: a second rewind does not cut again a round the first one cut.
- The line numbers of a round's added lines are those of that round's tip, not moved through the rounds after it.
- Each round is one `git diff`: a batch with n rounds reads n diffs where it read one.
- Code: `stepCommits`, `spanOf`, `readRounds` and `keptPaths` in `src/checks/step-commits.ts`, `keptTestsOf` in `src/checks/kept-findings.ts`, `addedLinesOf` in `src/checks/red-proof.ts`.
