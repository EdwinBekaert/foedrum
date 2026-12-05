# 1472. The commit-reading shells' real-git tests go, and they are tested on recorded git output

Date: 2026-12-05 · Status: Accepted · Amends [0203](0203-an-open-pull-request-s-checks-run-on-its-merged-tree-when-its-base-moves.md) (`test/integration/merge-tree.test.ts` no longer makes the merged tree with real git, and no test shows `git log`, `git describe` or a hook of the clone's in it)

## Context
Four integration files tested with real git the shells that read a commit in the clone without checking it out there, 12 tests:
`test/integration/merge-tree.test.ts` (8) the merge tree, the merged tree, the scratch tree and the branch commit of `src/workspace/merge-tree-git.ts` ([ADR 0198](0198-an-open-pull-request-is-merge-tree-checked-when-its-base-moves.md), [ADR 0203](0203-an-open-pull-request-s-checks-run-on-its-merged-tree-when-its-base-moves.md), [ADR 0313](0313-the-engine-runs-brett-s-mutants-in-scratch-trees-against-a-fresh-baseline.md), [ADR 0412](0412-foedrum-refreshes-and-commits-the-npm-lockfile-a-release-bump-leaves-behind.md));
`test/integration/finding-files.test.ts` (2) the files a finding names ([ADR 0421](0421-the-engine-marks-a-taster-finding-whose-file-or-line-does-not-exist-at-the-head-it-reviewed.md));
`test/integration/plan-paths.test.ts` (1) a plan's paths ([ADR 0233](0233-a-plan-is-an-out-doc-whose-paths-the-engine-checks-shown-as-one-comment-per-order.md));
and `test/integration/house-yeast-plans.test.ts` (1) a repository's house-yeast rules read by the attempt plans ([ADR 0169](0169-house-yeast-rules-reach-a-batch-s-brewers-by-scope-and-lens.md)).
ADR 0203 names the first as how the merged tree meets real git, in a blobless clone too, with `git log` and `git describe` working in it and no hook of the clone's running.
#1419 aims at no test starting an external tool, a shell over a tool tested on the commands it builds and on the tool's answers recorded once, as [ADR 1456](1456-the-attempt-worktree-clone-and-changed-path-real-git-tests-go-and-they-are-tested-on-recorded-git-output.md), [ADR 1460](1460-the-cleanup-scripts-real-git-tests-go-and-they-are-tested-on-recorded-git-output.md) and [ADR 1470](1470-the-state-branch-real-git-tests-go-and-two-machines-are-two-replays-of-recorded-git-output.md) did.

## Decision
- **The shells' tests on git's own output read git's answers recorded once** in `test/fixtures/git/commit-reads/`, in ADR 1456's form, one file per scenario: every command with its folder, input, git's exit code, stdout and stderr, and the files of a scratch tree git checked out. The README there names the repositories, the calls, git 2.56.0 and the fixed dates, and says how to record again.
- `gitOnRecording` (`test/helpers/recorded-worktree-git.ts`) replays them, and each test asserts that no call went unanswered and no recorded call went unused. They hold the checks no unit test held on git's own answers: a clean merge and a conflict named by file in a clone whose configuration names a merge driver, the clone only read; the merged files checked out with the clone's tag in the directory's `packed-refs`, in a full and a blobless clone, and both removed after; a mutant's edit over a checked-out file, and the scratch tree removed also when the run fails; a refreshed file committed on an attempt's branch, the branch moved from its tip; a finding's files read by their literal names, a folder, a missing path and another letter case giving no text; a plan's files and folders found in a blobless clone whose origin is gone; and a repository's rule selected for a change to a path with a double quote, a rule that is not UTF-8 named invalid, and a link, a folder and a file that is not `.md` left out.
- The other checks are already held by unit tests on the fake git (the pull request lists each with where it is held): the merge in a git directory of Foedrum's own with `core.hooksPath` at the null device, the commit of the merged tree on head and tip as Foedrum, the promisor remote at the URL Foedrum names, the refreshed file hashed inside the scratch tree through its own git directory, so the tree's `.gitattributes` and `core.autocrlf` take part, and the literal pathspecs.
- The four files are deleted.

## Consequences
- Twelve tests that started git go; no test of these shells starts git now.
- What only git did in them is no longer run by any test: `git log` and `git describe` in the merged tree, a hook of the clone's not running, a blob fetched from the URL Foedrum names, a merge driver of the clone's taking no part, and a checkout's CRLF stored with the repository's line ends. Each is git's behaviour under options and files the unit tests check Foedrum gives.
- When git changes the output of these commands, or what it checks out, the recordings are redone by hand, as ADR 1456 says of its own.

## Existing Brewery
Nothing by hand: no Brewery file, setting or behaviour changes.

## Alternatives considered
- **Keep the line-end tests of the branch commit against real git**, since only they show that a refreshed lockfile keeps the repository's line ends: they test git's reading of `core.autocrlf` and `.gitattributes`, which #1419 rules out, as ADR 1470 let the hook test go.
- **One recording for all the merge-tree shells**: the replay would answer it as well, but `unused()` would then say only that some shell left a call unmade, not which.
