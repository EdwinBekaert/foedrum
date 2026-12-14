# 0554. `base-merge.test.ts` goes, and the merge is tested on the fakes and recorded git output

Date: 2026-12-05 · Status: Accepted · Amends [0164](0164-a-batch-merges-its-base-before-its-last-check.md) (the integration test it names for the three cases and a merge found after a kill) and [0551](0551-nip-test-ts-goes-and-the-demo-is-the-end-to-end-proof.md) (no test starts an external tool, a shell's own tests included, not only one that uses the tool as a stage for the engine) · Amended by [0556](0556-the-tests-guard-s-real-git-tests-go-and-it-is-tested-on-recorded-git-output.md)

## Context
ADR 0164 says `test/integration/base-merge.test.ts` shows the merge of the base before green with real git: a clean merge, a conflict, a base that did not move, and a merge found after a kill.
Since then the file has also covered git run through the worktree's record under the clone ([ADR 0029](0029-attempt-worktrees-layout-claims-and-repair.md)) and a conflict kept in progress with its markers ([ADR 0244](0244-a-conflict-with-the-moved-base-sends-its-batch-back-to-the-fix-step.md)).
Three of its six tests used git as a stage for the engine: they built a bare origin and two clones and brewed through `openDriver`.
The other three tested the shell itself against real git, on one clone: `baseMergeTarget` over `openWorktreeMerge`, with no driver.
ADR 0551 decided that no test starts an external tool only as a stage for the engine; the engine's tests run on the fakes, and the demo is the one end-to-end proof (#1419, [ADR 0550](0550-the-test-first-run-through-opendriver-is-a-unit-test-on-the-fakes.md), [ADR 0551](0551-nip-test-ts-goes-and-the-demo-is-the-end-to-end-proof.md)).
That was the scope of its piece of #1419, not a limit on it: #1419 aims at no test starting an external tool, a shell over a tool tested on the commands it builds and on the tool's answers recorded once.

## Decision
- **No test of the base merge starts git, its shell's tests included.** This goes past ADR 0551's "only as a stage for the engine" on purpose, as #1419 asks: the shell's tests check the commands it sends and read git's answers recorded once, never a real git.
- **The driver's side moves to `test/unit/base-merge-driver.test.ts`.** It runs `openDriver` on `fakeWorktrees`, `fakeWorktreeMerge` and `fakeBranchPush`, and checks that a base that moved is merged into green's worktree before green runs and that the pull request is pushed from that merge. It also checks that a base that did not move is merged nowhere and green's own commit is pushed, and that a conflict runs no green, pushes nothing and leaves the batch Stuck naming the files.
- **Reading git's own output moves to `test/unit/base-merge-git.test.ts`,** from output that git 2.56.0 wrote once, recorded by hand in `test/fixtures/git/base-merge/` with the commands and the repository that produced it. Every date in the recording is fixed, so a second recording gives the same commit ids, and the shell's tests name no folder git wrote: ADR 0550's objection to replaying git's answers, that the ids and folders differ from run to run, does not hold here. That output is the unmerged files of a conflict, `git status --porcelain=v2` and `git grep` of a conflict kept in progress and of one half resolved, and the parents of the merge a brewer concluded.
- What the deleted file held that the unit tests already hold is not repeated. The pull request that makes this change lists each check with where it is held.
- `test/integration/base-merge.test.ts` is deleted.

## Consequences
- The base merge's tests start no process, and no load can push them past a deadline.
- What a real git does in the merge (whether `--git-dir` and `--work-tree` keep a brewer's `.git` file out, which files a merge leaves unmerged, how it aborts) is seen only in the recorded output: the demo's base never moves while it brews, so its green merges nothing, and no test runs a real merge, conflict or abort. When git changes the format of those commands' output, the recording is redone by hand, as ADR 0550 says of its own recordings.

## Existing Brewery
Nothing by hand: no Brewery file, setting or behaviour changes.

## Alternatives considered
- **Keep the file in the integration suite:** it would still start git for each test to set up a bare origin and two clones, to show engine behaviour the fakes show, which #1419 rules out.
- **Keep only the three tests of the shell against real git, on one clone:** they would show that git's output still matches the recording and that `--git-dir` keeps a brewer's `.git` file out, but they start git, which #1419 rules out for every test; a check of the recordings on a new git version is later work.
