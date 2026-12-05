# 1470. The state branch's real-git tests go, and two machines are two replays of recorded git output

Date: 2026-12-05 · Status: Accepted · Amends [0054](0054-test-runs-below-normal-priority-and-review-runs-scoped-to-the-question.md) (there is no state-branch integration suite to time any more) and [0061](0061-chaos-faults-at-sites-shrinking-worktrees-and-the-state-branch.md) (the state branch's shell is no longer tested against real git in `test/integration/`, but on git's recorded answers)

## Context
`test/integration/state-branch.test.ts` tested the state branch's shell (`openStateBranch` in `src/engine/state-branch-git.ts`, [ADR 0024](0024-state-branch-layout-outbox-and-divergence.md)) with real git, 5 tests: a bare origin and two clones of it as two machines, each with its own work root and database.
It showed a deleted database rebuilt identically, on the same machine and on another; an engine stopped when another engine pushed in between, and rebuilt once its database was moved aside; a stale branch ref lock and `HEAD.lock` removed where git keeps them; a push a remote hook refuses reported as failed; and that no hook of the clone runs, `post-commit` included.
ADR 0061 names it as how the state branch's shell meets real git, and ADR 0054 times its suite.
#1419 aims at no test starting an external tool, a shell over a tool tested on the commands it builds and on the tool's answers recorded once, as [ADR 1456](1456-the-attempt-worktree-clone-and-changed-path-real-git-tests-go-and-they-are-tested-on-recorded-git-output.md) and [ADR 1460](1460-the-cleanup-scripts-real-git-tests-go-and-they-are-tested-on-recorded-git-output.md) did.

## Decision
- **The shell's tests on git's own output read git's answers recorded once** in `test/fixtures/git/state-branch/`, in ADR 1456's form, one file per machine and scenario: every command with its folder, git's exit code, stdout and stderr, and the files of the machine's state worktree git wrote and removed, its `.git` file and the files it checked out among them. The README there names the scenarios, the calls, git 2.56.0 and the fixed dates, and says how to record again.
- **Two machines are two replays**: a test gives each machine a recorded git of its own, `gitOnRecording` in `test/helpers/recorded-worktree-git.ts` over that machine's file, in one folder, so what one machine's flushes committed is what git checks out for the other, through git's own answers.
- `test/unit/state-branch-git.test.ts` holds on them the checks no unit test held: a database deleted and rebuilt identically (events, fold, deadlines, an effect and the pushed-through marker) on the same machine and on another, with the out doc git checked out, and the user's clone only read and given the worktree; an engine stopped by the other's push, its restart stopped, both naming the two heads, and its rebuild once the database is moved aside; the stale branch ref lock and `HEAD.lock` removed in the folders git names, and the flush pushed; and a push a remote `pre-receive` hook refuses reported as failed with git's own reason, the marker kept. Each test asserts that no call went unanswered and no recorded call went unused.
- The other checks are already held by unit tests on the fake git (the pull request lists each with where it is held): `core.hooksPath` at an empty folder on every call and `--no-verify` on the commit and the push, the signing check's ref deleted again, the out doc in the commit of its `step.finished`, and the push's outcomes from git's porcelain lines.
- The file is deleted.

## Consequences
- Five tests that started git go; no test of the state branch's shell starts git now.
- What only git did in them is no longer run by any test: that git, given `core.hooksPath` at an empty folder, runs no hook of the clone, `post-commit` and those `--no-verify` does not skip included, and that a lock file left in the folders git names blocks its commit. Each is git's behaviour under a configuration or a file the unit tests check Foedrum gives or removes.
- When git changes the output of these commands, or what it checks out, the recordings are redone by hand, as ADR 1456 says of its own.

## Existing Brewery
Nothing by hand: no Brewery file, setting or behaviour changes.

## Alternatives considered
- **Keep the hook test against real git**, since only it shows that no hook of the clone runs: it tests git's reading of `core.hooksPath`, which #1419 rules out, as ADR 1460 let the fsmonitor tests go.
- **One recording for both machines**: the replay tells the calls apart by their folder, so it would answer them as well, but one file would hide which machine sent what, and `unused()` would no longer say which machine left a recorded call unmade.
