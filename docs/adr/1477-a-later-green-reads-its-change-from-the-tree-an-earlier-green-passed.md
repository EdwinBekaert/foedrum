# 1477. A later green reads its change from the tree an earlier green passed

Date: 2026-12-06 · Status: Accepted · Amends [0242](0242-a-repository-can-name-a-fast-local-test-and-its-pull-request-checks-are-the-full-gate.md) (`{base}` of `testChanged` is the commit the batch's change starts from, except for a later green), [0274](0274-the-red-proof-reads-line-coverage-of-the-change-and-a-test-map-not-test-names.md) (the uncovered-line check judges the lines both changes added, for a later green), [0342](0342-a-test-the-gauger-names-that-the-run-does-not-report-is-said-to-be-not-proven.md) (a green narrowed to the passing tree compares no names) and [0540](0540-green-runs-the-tests-closest-to-the-change-and-the-pull-request-s-ci-stays-the-full-gate.md) (what green's change is read from) · Amended by [1506](1506-a-narrowed-green-compares-the-named-tests-of-the-test-files-it-ran.md) and [1834](1834-green-after-a-merge-of-main-leaves-out-the-files-only-main-changed.md)

## Context
Green's `testChanged` line reads the change from the batch's start, or from the base it merged (ADR 0452), so a fix round's green runs the tests closest to everything the batch changed, though the round changed one or two files.
On 2026-12-05, Brewery #131's green #8 came after a round that changed `src/engine/pre-existing-issues.ts` and one test file, and ran 16,268 tests in 13 minutes, because the batch as a whole changed `src/engine/fold.ts`, which 249 test and helper files import directly.

## Decision
- **A later green reads the change from the tree an earlier green passed.** When the attempt of the step just before the running one succeeded under the same recipe, its tree is the commit it checked (its merge of the base, else its start commit, as ADR 0514 reads it), and when git says that commit is an ancestor of the running attempt's branch, `{base}` is that commit. A first green, a green after one that did not pass, a retry of one, a green under another recipe (whose step may not have run the tests) and a tree not on the line read the change as before.
- **A merge of main between the two greens counts in the change.** The running green merges the base after the tree the earlier green passed, so the files main gained are in the change since that tree, and the tests closest to them run. That is more tests than the round's own files reach, never fewer, and a file the base gained may well be one the batch's tests do not reach.
- **The uncovered-line check judges the lines both changes added.** Its coverage is that of the narrower run, so a line an earlier round added, which that round's green ran, would read as uncovered. A green that ran `testChanged` from the passing tree judges only the lines added both since the batch's merged base and since that tree (`commonChange`); a line main gained in the merge between the two greens is in the second change only, and is never the batch's. A green that ran the full `test` judges every line the batch added, as before. The test maps, the test kinds and the freshness of the map keep the merged base.
- **A green narrowed to that tree does not compare the Gauger's named tests.** Its reports hold only the tests closest to the round's files, so every named test an earlier green ran would read as unreported (ADR 0342). Such a green records no `unreported`, and the latest attempt that has one, the earlier green, decides the status comment and the merge brief. A green that ran the full `test` compares the names as before.
- **The Gauger and the Cellarman keep their input.** Their `testChanged` line reads from the base the batch merged, else where it started.

## Consequences
- A fix round's green runs the tests closest to the files that round changed, not to the whole batch's.
- A fix-round change that breaks a test reaching it only through a file an earlier round changed shows in the pull request's CI, a round later, along its pull-request route (ADR 0219). CI stays the full gate, as ADR 0540 says of any far test.
- Existing Brewery: nothing by hand. The rule applies to every green that follows a passing one, with no setting.
- The check step reads git once more (`merge-base --is-ancestor`) for a green that follows a passing one, and, when it ran `testChanged` from that tree, the diff since it.

## Alternatives considered
- **Reading from the batch's start whenever main was merged between the greens**: keeps the old cost for every batch that merges main, which is most.
- **Leaving the uncovered-line check on the batch's start**: fails the later green on lines an earlier green ran, sending a Cellarman to cover code that is covered.
