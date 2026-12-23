# 2025a. The Finer reports test findings, and the tests guard hands over only along a findings route to the Gauger

Date: 2026-12-19 · Status: Accepted · Amends [0528](0528-a-gauger-round-that-only-updates-tests-is-proven-by-passing-whoever-sent-it-and-the-tests-guard-hands-over-to-the-gauger.md) (the guard hands over only from a step whose findings route goes to the proven step) and [0166](0166-the-finer-simplifies-a-batch-s-change-before-green.md) (the Finer's out doc also takes test findings) · Amended by [2214](2214-a-merged-batch-s-leftovers-go-into-one-issue-per-target-repository.md)

## Context
The Finer may not change a test the red step wrote or an older test, and its out doc had no place for a defect it found in one. An edit of such a test was refused by the `testsUnchanged` guard, and [ADR 0528](0528-a-gauger-round-that-only-updates-tests-is-proven-by-passing-whoever-sent-it-and-the-tests-guard-hands-over-to-the-gauger.md) then sent the batch to the Gauger, whose round, proof and code round are a heavy price for a step that only simplifies and has nothing to ask of the Gauger.

## Decision
- **Test findings.** A `fining` out doc takes `testFindings`, at most 50 of `{ file, line, why }` with `line` optional, `file` one line of at most 1,000 characters. They are neither `changes` nor `unchanged`, send no round and hold nothing up.
- **Filed as issues.** Once every pull request of the batch merged, each test finding of a step's latest attempt that succeeded opens a `foedrum:pre-existing` issue in the Brewery, through the ledger, under the same conditions as a Taster's pre-existing finding ([ADR 0356](0356-a-pre-existing-finding-becomes-a-brewery-issue-once-the-pull-request-merges.md)), with no cap below the out doc's own. Its title and body hold model text with secrets left out and are cut as a Taster's finding is, and in the body it is escaped.
- **The guard hands over only along a route.** A refused attempt goes to the proven step only from a step whose findings route goes to that step, a parallel group's route counting for its children. Any other step, the Finer and the Blender of the default recipes among them, is tried again as after any failure, and its attempts run out in its own step.

## Consequences
- A defect of a test the Finer sees reaches a person as an issue instead of an edit the guard refuses.
- A Finer whose retry is refused too stops the batch at `fine`.
- A Brewery's own guarded step gets the hand-over only with a findings route to the proven step; a lone step whose findings route goes to another step gets none, though its findings on the Gauger's tests still go there.
- A Brewery's own Finer brewer may add `testFindings` without any other change; one that does not writes none.

## Alternatives considered
- **A findings route from `fine` to the Gauger.** A round of the Gauger, the red proof and the Cellarman for a defect that was not the order's to fix.
- **Let the Finer edit the test.** It is what the guard of [ADR 0358](0358-an-older-test-changes-only-in-the-gauger-s-red-commit.md) refuses.
- **File them at once.** A batch that ends without a merge would leave issues about tests that never reached the base.
