# 0485. A conflict round resolves an older test in the merge commit

Date: 2026-11-30 · Status: Accepted · Amends [0244](0244-a-conflict-with-the-moved-base-sends-its-batch-back-to-the-fix-step.md) (the route input says a conflicting test file is resolved in the merge commit) and [0358](0358-an-older-test-changes-only-in-the-gauger-s-red-commit.md) (a merge's resolution of an older test is allowed, and the Cellarman is told so) · Amended by [1402](1402-a-conflict-goes-to-the-blender-a-step-that-runs-only-when-a-route-sends-the-batch-to-it.md) and [2148d](2148d-a-kept-merge-s-route-input-says-what-the-tests-guard-excuses.md)

## Context
A conflict round leaves the base merge in progress in the Cellarman's worktree, and its route input says to resolve each file, `git add` it, `git commit` the merge, and never abort it. The Cellarman's persona says the opposite for test files: it never changes an older test, and a test the order breaks is a finding for the Gauger.

The tests guard does not judge a merge's resolution. It reads an attempt's commits in stretches between merges and leaves out what a merge commit brings in ([ADR 0358](0358-an-older-test-changes-only-in-the-gauger-s-red-commit.md)). So resolving a conflicting older test inside the merge commit is allowed, and nothing told the Cellarman so.

On 2026-11-28, Brewery #44's pull request #1252 conflicted with main in a test file that main's #1259 and #1252 both changed. The Cellarman followed its persona and sent the test file to the Gauger as a finding. The Gauger's round starts at the task tree without the merge, so it could not see main's test and ended blocked. The way out was a hand merge and a rewind.

## Decision
- **The route input says it.** The text every kept merge's route input ends with (a pull request's conflict, the merged-tree route, a check step's base merge, a resumed session) says that every conflicting file is resolved in the merge commit, a test file included, since the tests guard does not read what a merge resolves, and that only a test the batch's own change breaks goes to the Gauger.
- **The persona says it.** The Cellarman's "Keep the older tests" rule names the exception: a conflict of the base merge a route input tells it to conclude.
- **The guard does not change.** A regression test pins that an attempt whose merge commit resolves a conflict in an older test file passes the tests guard.

The version of the default Cellarman rises, as its prompt changed.

## Consequences
- A conflict in an older test is resolved where both sides are visible, in the merge, and no Gauger round is sent for it.
- A merge commit may now hold a change to an older test that no red proof read. [ADR 0474](0474-a-gauger-round-the-cellarman-sent-back-that-only-updates-older-tests-is-proven-by-passing.md) still holds for a test the batch's own change breaks.
- The exception is words in a prompt: a Cellarman may also edit an older test outside the merge commit, which the guard still fails.

## Alternatives considered
- **Make the guard read a merge's resolution.** It would fail the resolution the order wants allowed, and ADR 0358 left merges out for that reason.
- **Leave the persona as it was.** The Cellarman then sends every conflicting test file to a Gauger that cannot see the merge.
