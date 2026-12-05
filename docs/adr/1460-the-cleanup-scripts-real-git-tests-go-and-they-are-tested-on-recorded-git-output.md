# 1460. The cleanup scripts' real-git tests go, and they are tested on recorded git output

Date: 2026-12-05 · Status: Accepted · Amends [0054](0054-test-runs-below-normal-priority-and-review-runs-scoped-to-the-question.md) (there is no worktrees-clean integration suite to time any more), [0070](0070-tests-never-hold-the-wall-clock-to-a-limit.md) (`worktrees-clean.test.ts`, whose deadlines it names, is gone) and [0095](0095-the-cleanups-read-a-worktree-through-its-record-and-run-no-fsmonitor-or-hook.md) (no test runs a planted fsmonitor command or clean filter under real git any more)

## Context
Two integration files tested the cleanup scripts' shells over git with real git, 9 tests in all:
`test/integration/worktrees-clean.test.ts` (8) ran `scripts/worktrees-clean.ts`, which removes the merged session worktrees and their branches, in a main checkout with a bare origin and a second clone that merges as GitHub does;
`test/integration/remove-scratch.test.ts` (1) ran `scripts/remove-scratch.ts`, which removes /brew-review's scratch folder.
ADR 0095 says `worktrees-clean.test.ts` shows with real git that a planted `core.fsmonitor` command or clean filter never runs; ADR 0070 names its deadlines and ADR 0054 times its suite.
#1419 aims at no test starting an external tool, a shell over a tool tested on the commands it builds and on the tool's answers recorded once, as [ADR 1456](1456-the-attempt-worktree-clone-and-changed-path-real-git-tests-go-and-they-are-tested-on-recorded-git-output.md) did for the attempt worktree manager.

## Decision
- **The two shells' tests on git's own output read git's answers recorded once** in `test/fixtures/git/cleanup/`, one file per set of repositories, in ADR 1456's form: the commits, the worktree files and record files as they were before the first call, and every command with its folder, git's exit code, stdout and stderr, and the files git wrote and removed. The README there names the repositories, the calls, git 2.56.0 and the fixed dates, and says how to record again.
- `test/helpers/recorded-worktree-git.ts` reads a recording from any folder under `test/fixtures/git/`. `test/unit/cleanup-recorded-git.test.ts` holds on it: the session-start run only in the main checkout, as git names its git dir; one cleanup that removes two merged worktrees whose remote branch is gone (one holding a review's scratch clone in its ignored `.foedrum/`) with their branches, prunes a nested record git wrote with a relative path, and drops a read-only record without a `gitdir` file that git's own prune emptied but could not remove, and keeps a dirty worktree, one with a planted git folder, one locked by a live session, an unmerged one, a never-pushed one, one whose remote branch stays and one git refuses for its submodule, each with its line; and a scratch removal that takes its tree's record, keeps another review's and refuses the checkout. Each test asserts that no call went unanswered and no recorded call went unused.
- To reach the session-start choice without starting the script, its command line is read by `readCommandLine` in `scripts/worktrees-clean/core.ts`, and `cleanupFolder` in the shell asks git for the two dirs; the script passes `process.argv`, its environment and working directory to it.
- The other checks are already held by unit tests on fakes (the pull request lists each with where it is held): the status through the worktree's record with `--ignore-submodules=all`, and the fetch, status and removal with `core.fsmonitor` off and no hooks (`test/unit/worktrees-clean-shell.test.ts`), clearing read-only files before `git worktree remove` and removing a read-only record (`test/unit/attempt-worktrees-clean.test.ts`, through the shared `removeWorktree`, and `test/unit/platform-remove.test.ts`), and the plans (`test/unit/worktrees-clean-core.test.ts`, `test/unit/remove-scratch-core.test.ts`).
- The two files are deleted, and `test/integration/read-only.ts`, which only they used.

## Consequences
- Nine tests that started git, and node as a planted fsmonitor command, go; no test of these shells starts git now.
- What only git did in them is no longer run by any test: that git, pointed at a worktree's record with `core.fsmonitor` off and no hooks, runs no command a planted git folder or submodule names; that a fetch's maintenance prunes a record without a `gitdir` file unless it is read-only; and `git worktree remove` over read-only files. Each is git's behaviour under an option, a configuration or a call the unit tests check Foedrum makes.
- When git changes the output of these commands, or what it writes for a worktree, the recordings are redone by hand, as ADR 1456 says of its own.

## Existing Brewery
Nothing by hand: no Brewery file, setting or behaviour changes.

## Alternatives considered
- **Keep the fsmonitor tests against real git**, as ADR 0095 made them: they show git's behaviour under options whose use the unit tests check, and start node as the planted command; ADR 1456 let the same kind of test go for the attempt worktrees.
