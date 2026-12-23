# 1798a. Each round of the Gauger is read from its own start to its own tip

Date: 2026-12-12 · Status: Accepted · Amends [0478](0478-a-step-s-commits-end-at-the-tip-its-attempt-recorded-when-it-finished.md) (`stepCommits` is one range per round), [0495](0495-a-step-s-commits-before-a-rewind-end-where-the-rewind-put-the-batch.md) (which rounds a rewind leaves, and where) and [0358](0358-an-older-test-changes-only-in-the-gauger-s-red-commit.md) (the red proof and `testsUnchanged` no longer read the rounds as one change) · Amended by [1930](1930-a-rewind-keeps-the-commits-of-a-gauge-round-that-recorded-no-tip.md), [2102](2102-the-tests-guard-reads-the-base-merges-between-the-gauger-s-rounds.md) and [2124b](2124b-a-gauger-round-is-read-without-what-a-merge-of-the-base-brought-in.md)

## Context
`stepCommits` gave one range, from where the Gauger's first attempt started to the tip of its latest success.
When the Cellarman's code lies between two rounds (a findings route or a rewind to the Gauger sent the second), that range holds the code too.
The red proof then took the Cellarman's test files and lines for the Gauger's, and the guard demanded them of every later attempt.
That reaches every test-first batch with a second Gauger round.

## Decision
- `stepCommits` gives one range for each round of the step that succeeded: from the commit the round's worktree started at (a retry or an answer is the round it follows) to the tip it recorded.
- A round the batch ran again from the same commit is left out with the rounds after it, whichever rewind caused it, so a second rewind does not bring back what the first dropped.
- After a rewind, git says where the commit it put the batch at (`put`) lies among the rounds of the run before it, by `git merge-base --is-ancestor` in the repository's clone: a round whose start is `put` or not before it is left out; a round whose tip is at or before `put` stays whole; a round with `put` inside it ends at `put` (ADR 0495); a round with `put` on no line through its tip is left out.
- A round that began at or after the attempt the rewind scheduled is of the run after the rewind and is not asked; while that attempt has not started, the run before ends where the rewind recorded it.
- When git cannot say, the reader fails: the red proof and the guard block on the environment, and the other readers read nothing.
- The red proof, the tests guard, `redTestFiles`, the narrowed green, the kept-tests reader and `gaugerFixes` read the rounds one after the other (`readRounds`); where one commit is wanted, the first round's start and the last round's tip (`spanOf`) serve: the maps, the merges of the base, the file at the proven step's start.
- A file two rounds changed holds the added lines of both for the skip check and for the lines a Taster's findings keep, and a path a later round deleted is no kept path.

## Consequences
- A commit a person names inside the Cellarman's code, after the last round or between two rounds, cuts no round and leaves out the rounds that started after it: the code lies in no round.
- Only the latest rewind cuts a round: a second rewind does not cut again a round the first one cut.
- `stepCommits` is asynchronous and asks git up to three questions per round of the run before the latest rewind; a batch that was never rewound asks none.
- The line numbers of a round's added lines are those of that round's tip, not moved through the rounds after it.
- Each round is one `git diff`: a batch with n rounds reads n diffs where it read one.
- Code: `stepCommits`, `spanOf`, `readRounds` and `keptPaths` in `src/checks/step-commits.ts`, `keptTestsOf` in `src/checks/kept-findings.ts`, `addedLinesOf` in `src/checks/red-proof.ts`.
