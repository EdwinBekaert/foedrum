# 0478. A step's commits end at the tip its attempt recorded when it finished

Date: 2026-11-29 · Status: Accepted · Amends [0358](0358-an-older-test-changes-only-in-the-gauger-s-red-commit.md) (where the testsUnchanged guard's read of the Gauger's commits ends, and "No event, schema or recipe field changes"), [0118](0118-retrymode-resume-loads-and-an-answer-resumes-the-session-that-asked.md) (where the red proof's read of its `of` step's commits ends), [0474](0474-a-gauger-round-the-cellarman-sent-back-that-only-updates-older-tests-is-proven-by-passing.md) (where the first round's own change ends) · Amended by [0495](0495-a-step-s-commits-before-a-rewind-end-where-the-rewind-put-the-batch.md), [0556](0556-the-tests-guard-s-real-git-tests-go-and-it-is-tested-on-recorded-git-output.md), [1456](1456-the-attempt-worktree-clone-and-changed-path-real-git-tests-go-and-they-are-tested-on-recorded-git-output.md), [1798a](1798a-each-round-of-the-gauger-is-read-from-its-own-start-to-its-own-tip.md) and [1930](1930-a-rewind-keeps-the-commits-of-a-gauge-round-that-recorded-no-tip.md)

## Context
ADR 0358 has the testsUnchanged guard read what the Gauger committed from where its first worktree started to its branch, `refs/heads/foedrum/<batch>/gauge/<n>`, and the red proof reads the same range (`stepCommits`).
The cleanup deletes the attempt branches of an ended batch, and a batch on tap is ended: its pull request is open, and only its task tree's branch is held.
When the pull request is sent back to `implement`, or a Taster's round after it reaches `implement`, the guard asks git for a branch that is gone, and the attempt ends blocked on its environment.
On 2026-11-28 Brewery #44 (#1174, pull request #1252) ended `blocked (environment): the guard testsUnchanged cannot read the commits of step implement: fatal: bad revision 'refs/heads/foedrum/foedrum-1174/gauge/2'`; the clone held `gauge/3`, a blocked attempt, and not `gauge/2`, the succeeded one.

## Decision
- When a brewer's attempt succeeds, the driver reads the tip of its branch in the clone before it records the end, and `step.finished` carries it as `tip`.
  A resumed attempt records the tip of the branch of the attempt whose worktree it ran in (ADR 0117), as the commits of a step always were read from that branch.
  An attempt that did not succeed, one that is no brewer's and one with no worktree record none: a Brewery order's attempt in a folder of checkouts (ADR 0301) has no branch to read.
- `stepCommits` ends its range at the `tip` of the step's latest attempt that succeeded, a commit, and no longer at a branch.
  It has no range for a step none of whose attempts recorded a tip, as it has none for a step none succeeded.
- `sentBackRound` (ADR 0474) ends the first round's own change at the `tip` of the step's first attempt that succeeded in the current run, and has no round when that attempt recorded none.
- A commit outlives the branch that held it: the Gauger's commits are ancestors of the task tree's branch, which the cleanup keeps for the open pull request, and of the branch pushed for it, so the cleanup deleting `gauge/2` leaves them reachable and readable.
  The integration test removes the branches by the cleanup and reads the range after it.
- The worktree manager reads a branch's tip with `tip(ref)`, and throws when the branch is not there; a tip the driver cannot read keeps the attempt's lease until it expires, as any other end whose reading throws does.
- The guarded attempt's own branch is still read as a branch: it exists while its checks run (ADR 0452).

## Consequences
- The guard, the red proof and the checks before a brewer's end read the Gauger's commits on a route after the pull request opened, as they do before it.
- `step.finished` has a new field, optional because only a brewer's attempt that succeeded has one; no event written before it is read (before the first publish nothing old is kept).
- Code: `tipOf` in `src/engine/driver.ts`, `tip` in `src/workspace/attempt-worktrees-git.ts`, `tip` on the event, the command and the folded attempt (`src/schemas/events.ts`, `src/engine/decide.ts`, `src/engine/fold.ts`), `stepCommits` and `sentBackRound` in `src/checks/step-commits.ts`.
- By hand in an existing Brewery: nothing; a batch whose Gauger succeeded before this change has no tip and no range, so its guard and red proof run as for a step that was skipped.
