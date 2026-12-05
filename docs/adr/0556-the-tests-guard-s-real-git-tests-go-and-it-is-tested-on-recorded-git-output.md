# 0556. The tests guard's real-git tests go, and it is tested on recorded git output

Date: 2026-12-05 · Status: Accepted · Amends [0554](0554-base-merge-test-ts-goes-and-the-merge-is-tested-on-the-fakes-and-recorded-git-output.md) (the base merge is no longer the one shell tested only on git's answers recorded once), [0021](0021-unit-tests-spawn-no-processes.md) (no integration test catches the guard's recordings going stale: they are recorded again by hand) and [0478](0478-a-step-s-commits-end-at-the-tip-its-attempt-recorded-when-it-finished.md) (the read of the Gauger's range after the cleanup removed its branches is held by a unit test on a fake git, not an integration test)

## Context
Four integration files tested what the testsUnchanged guard and the red proof read of a step's commits with real git, 11 tests in all:
`test/integration/step-commits-in-clone.test.ts` showed that both read in the clone, never by discovery in an attempt's worktree whose `.git` file points at a decoy repository (#210, [ADR 0078](0078-the-red-proof-reads-the-test-report-and-testsunchanged-compares-lines.md)), and that the guard reads the test map the proven step committed ([ADR 0274](0274-the-red-proof-reads-line-coverage-of-the-change-and-a-test-map-not-test-names.md));
`tests-guard-base-merges-in-git.test.ts`, `tests-guard-own-merge-in-git.test.ts` and `tests-guard-shared-removal-in-git.test.ts` showed the guard on git's own diff and commit graph after a merge of the base, a merge the brewer made itself, and a removal the Gauger and main both made ([ADR 0501](0501-a-line-main-changed-through-a-base-merge-is-not-the-attempt-s-to-keep.md)).
No decision record names one of the four files; ADR 0478 names one of their tests in words: "The integration test removes the branches by the cleanup and reads the range after it."
#1419 aims at no test starting an external tool, a shell over a tool tested on the commands it builds and on the tool's answers recorded once, as ADR 0554 did for the base merge.

## Decision
- **No test of the testsUnchanged guard's own starts git;** the demo still runs it end to end with real git, on an attempt that keeps the Gauger's tests and a base that never moves ([ADR 0551](0551-nip-test-ts-goes-and-the-demo-is-the-end-to-end-proof.md)). Its tests on git's own diff and commit graph read git's answers recorded once in `test/fixtures/git/tests-guard/`, one file per repository: the commits it made, and every command the guard and its test map sent in the clone with git's exit code, stdout and stderr. The README there names the repositories, the commands, git 2.56.0 and the fixed dates, and says how to record again. Every date is fixed, so a second recording gives the same commit ids and the same files.
- `test/helpers/recorded-guard-git.ts` runs `guardTests` with `testMaps` on a git that answers each call from a recording and fails, as git does on a bad revision, a call the recording holds no answer to, so the guard's commands are checked by the answers they get.
- The seven tests of the three tests-guard files move, with their assertions, to `test/unit/tests-guard-recorded-git.test.ts`; the test-map case of `step-commits-in-clone.test.ts` moves to `test/unit/step-commits-first-worktree.test.ts`, with every call checked to run in the clone.
- The other three tests of `step-commits-in-clone.test.ts` are already held: a weakened assertion refused with every git call in the clone, and the Gauger's tip read after the cleanup removed its branch, by `test/unit/tests-guard.test.ts`; the red proof's reads in the clone by `test/unit/mapped-proof.test.ts`. They are not repeated. The pull request that makes this change lists each check with where it is held.
- The four integration files are deleted.

## Consequences
- The guard's tests start no process, and no load can push them past a deadline.
- What a real git does when a worktree's `.git` file points elsewhere is no longer run: the guard's tests check that git is only ever asked in the clone, which is Foedrum's part. When git changes the output of the guard's commands, the recordings are redone by hand, as ADR 0554 says of its own.

## Existing Brewery
Nothing by hand: no Brewery file, setting or behaviour changes.

## Alternatives considered
- **Keep the files in the integration suite:** they start git for each test to build a clone and worktrees, which #1419 rules out.
- **Record each git output as a file of its own, as `test/fixtures/git/base-merge/` does:** the guard sends some twenty commands per case, many of them diffs and blobs of one file; one JSON file per case keeps each command beside its answer, so a reader sees which answer the guard got for which question.
