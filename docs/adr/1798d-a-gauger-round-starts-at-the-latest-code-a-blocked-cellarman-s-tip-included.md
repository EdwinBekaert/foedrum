# 1798d. A Gauger round starts at the latest code, a blocked Cellarman's tip included

Date: 2026-12-12 · Status: Accepted · Amends [0358](0358-an-older-test-changes-only-in-the-gauger-s-red-commit.md) (where the step a red proof proves starts) and [0066](0066-the-task-tree-continues-from-the-latest-succeeded-attempt.md) (a blocked tip is the start of one step) · Amended by [2124](2124-a-fix-round-holds-the-blocked-round-s-commits-and-may-ask-for-the-base.md)

## Context
ADR 0358 starts the Gauger at its own latest success, without the code, so its new commits come before the code and the Cellarman writes the code again from the red proof's tip.
A Cellarman that commits a fix and then ends blocked on findings (a test it may not change is wrong) leaves those commits on a branch the task tree does not follow, so the Gauger's round started before them and the Cellarman had to be given them again as left out.
ADR 1798a reads each Gauger round from its own start to its own tip, and ADR 1798b proves a round that starts on code by passing, so a Gauger on code no longer reads the code as its own.

## Decision
- An attempt at the step the recipe's first red proof proves starts at the task tree, the latest code, not at its own latest success.
- When a round of the batch's current run that ended blocked on findings, in the batch's repository, came after the task tree's attempt and recorded a tip, the latest such round's branch is the start instead. A round of the proven step itself is never one: it is the Gauger's own, and no guard reads it. A rewind, or an open pull request that sent the batch back, starts at the task tree as before.
- A blocked end on findings records the branch tip as a success does, and the tests guard reads it like a success: a changed or removed red line, or a changed test file the base holds, fails it retryably, and a git failure blocks it on the environment. A blocked end on the environment, a failed end and a step without the guard stay unread.
- The Gauger's round commit still sets what the Cellarman is told to fix: the Cellarman starts at the red proof's tip after it.

## Consequences
- A blocked Cellarman's commits reach the Gauger's start only after the guard has read them. A step without the guard that ends blocked on findings is a start too, and its tip stays unread.
- A Gauger round sent back by a mutant step starts at the task tree too, so Brett's survivor tests are written on the code.
- A Cellarman round after such a Gauger round holds the blocked tip, so its left-out input has no commit to name for it.
- Code: `attemptStart` in `src/engine/task-tree.ts`, `tipOf` in `src/engine/driver.ts`, `guardTests` in `src/checks/tests-guard.ts`.
