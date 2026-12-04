# 0550. The test-first run through `openDriver` is a unit test on the fakes

Date: 2026-12-04 · Status: Accepted · Amends [0078](0078-the-red-proof-reads-the-test-report-and-testsunchanged-compares-lines.md) (the test that brews a test-first recipe) and [0121](0121-the-m1-end-to-end-test-runs-nip-through-serve-with-real-git-and-checks-and-faked-github-and-brewers.md) (the test it names for the red proof and the guard)

## Context
ADR 0078 names `test/integration/test-first.test.ts` as the test that brews a test-first recipe through `openDriver`, and ADR 0121 names it beside the unit tests of the red proof and the guard.
That file ran real git, real attempt worktrees and a real `node --test` run only as the stage for the engine: none of its assertions is about Foedrum's boundary with git or node.
It took about 30 s alone, and under a Brewery's load it ran past `waitUntil`'s 120 s and failed green twice for Brewery #98 (#1371).
The engine's tests run on the fakes (#1422); #1419 is open work to rebuild the other integration tests that use a real tool only as a stage the same way, and until it does they still start git, npm or a shell.

## Decision
- `test/unit/test-first-driver.test.ts` holds every assertion of the deleted file: the step order, the red proof's load error, the guard's reason, the tips each attempt recorded, and the red commits then the green one on the branch green ran on.
- It runs `openDriver` on `fakeWorktrees` and `snapshotGit` (`test/helpers/snapshot-git.ts`), a git over commits held in memory as whole files, which works out the diffs, trees and commit ranges the red proof, the guard and the test map read; any command, option or form of revision it does not know throws, naming the command.
- The test run's report is node `--test` TAP recorded once by hand from a real run of the same files, in `test/fixtures/node-test-tap/`, with the recording's folder written as `/work/app/`; the test's fake process runner writes it into the worktree with that folder replaced by the worktree's own.
- `test/integration/test-first.test.ts` is deleted.

## Consequences
- The run takes about 2 s of CPU time in the unit suite instead of about 30 s in the integration suite, and no load can push it past a deadline.
- A change in what node writes in its TAP, such as how it reports a file that fails to load, is no longer seen by this test, and the TAP parser's own tests (`test/unit/tap*.test.ts`) read recorded output too: the recording is redone by hand when node's format changes. No test runs node to see it, as #1419 asks.
- A change in the git commands the red proof, the guard or the test map send, or in their options, fails this test with the command the snapshot git does not know, until the fake learns it.

## Existing Brewery
Nothing by hand: no Brewery file, setting or behaviour changes.

## Alternatives considered
- **`commitGraphGit` (`test/helpers/commit-graph-git.ts`):** it holds each commit's diff as text, so every fake brewer would write its diff by hand beside its files, and a range of several commits would list one file once per commit, which real git does not.
- **Replaying git's answers recorded from a real run:** the commit ids and worktree folders differ from run to run, and the replay would say nothing a reader can check.
