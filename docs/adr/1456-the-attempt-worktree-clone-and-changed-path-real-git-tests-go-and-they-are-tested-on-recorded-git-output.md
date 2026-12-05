# 1456. The attempt worktree, clone and changed-path real-git tests go, and they are tested on recorded git output

Date: 2026-12-05 · Status: Accepted · Amends [0037](0037-attempt-worktrees-in-the-engine-and-driver-locks.md) (no test runs the real manager through the test driver), [0066](0066-the-task-tree-continues-from-the-latest-succeeded-attempt.md) (two writing steps through `openDriver` are shown on fake worktrees only), [0069](0069-check-steps-run-the-repositorys-commands-in-an-attempt-of-their-own.md) (a check step's real command in a real worktree is no longer run through `openDriver`), [0137](0137-the-push-its-lookup-and-the-worktree-fetch-run-in-the-clone-again.md) (`test/integration/clone-git.test.ts` goes) and [0557](0557-the-openpullrequest-push-s-real-git-tests-go-but-the-planted-clone-ones.md) (it no longer names `clone-git.test.ts` as a test against real git)

## Context
Three integration files tested the thin shells over git that make and read attempt worktrees with real git, 13 tests in all:
`test/integration/attempt-worktrees.test.ts` (9) ran the attempt worktree manager (`src/workspace/attempt-worktrees-git.ts`, [ADR 0029](0029-attempt-worktrees-layout-claims-and-repair.md)) in a user's clone and a managed bare clone, and three batches through `openDriver` with it;
`test/integration/clone-git.test.ts` (3) ran its fetch, `worktree add` and the push past the clone's failing hooks, past a branch made again as a folder, and in a managed blobless clone;
`test/integration/changed-paths.test.ts` (1) listed an attempt's changed paths ([ADR 0381](0381-a-brewer-that-writes-code-runs-the-quick-checks-before-its-end-and-is-sent-back-once.md)).
ADR 0037 names `attempt-worktrees.test.ts` as where the test driver runs the real manager, ADR 0066 for two writing steps through `openDriver`, and ADR 0069 for a check step's real command in a real worktree; ADR 0137 made `clone-git.test.ts`, and ADR 0557 names it for the push and the base fetch in a blobless clone.
#1419 aims at no test starting an external tool, a shell over a tool tested on the commands it builds and on the tool's answers recorded once, as [ADR 0554](0554-base-merge-test-ts-goes-and-the-merge-is-tested-on-the-fakes-and-recorded-git-output.md), [ADR 0556](0556-the-tests-guard-s-real-git-tests-go-and-it-is-tested-on-recorded-git-output.md) and ADR 0557 did.

## Decision
- **The manager's and `changedPaths`' tests on git's own output read git's answers recorded once** in `test/fixtures/git/attempt-worktrees/`, one file per repository: the commits it made, the worktree files Foedrum reads as they were before the first call, and every command sent there with its folder, git's exit code, stdout and stderr, and the worktree `.git` files and record files git wrote and removed. The README there names the repositories, the calls, git 2.56.0 and the fixed dates, and says how to record again; the recording's folder is written as `/work`.
- `test/helpers/recorded-worktree-git.ts` gives a git that answers each call once from a recording, by its folder, arguments and input, and writes and removes the files git did; a call the recording holds no answer to fails, as git does on a bad revision. `test/unit/attempt-worktrees-recorded-git.test.ts` holds on it: two attempts' worktrees at the base git resolved, the tip of a branch a step committed on, a Brewery order's detached checkout made and given back, the cleanup of the ended batch with every call in the user's clone and nothing changed there but Foedrum's worktrees and branches, the repair after a crash, a managed bare clone, and the paths an attempt's commits changed, past a rename and a delete.
- The other checks are already held by unit tests on fakes (the pull request lists each with where it is held): the commands and the decisions of the manager, the driver's worktrees (ADR 0066's task tree in `test/unit/driver.test.ts`, the repair at a driver's start in `test/unit/brewing.test.ts`), a check step's command in its own worktree and its route back through `onFail` (`test/unit/serve-check-steps.test.ts`), the engine's git in the clone with no hook or fsmonitor and the fetch with `--prune` (`test/unit/attempt-worktrees-git.test.ts`), and a partial clone's base fetch (`test/unit/branch-push-git.test.ts`).
- The three files are deleted.

## Consequences
- Thirteen tests that started git go; no test of these shells starts git now.
- What only git did in them is no longer run by any test: a hook of the clone's that fails, which `core.hooksPath` at the null device keeps out; a fetch past a branch the remote made again as a folder, which `--prune` handles; a blobless clone's lazy fetch of a file it has no copy of; read-only files and a stale `index.lock` under real git; and the commits a removed branch leaves in the clone. Each is git's behaviour under an option or a configuration the unit tests check Foedrum passes.
- When git changes the output of these commands, or what it writes for a worktree, the recordings are redone by hand, as ADR 0554 says of its own.

## Existing Brewery
Nothing by hand: no Brewery file, setting or behaviour changes.

## Alternatives considered
- **Keep the driver tests through `openDriver` with real git:** they show two steps and a check step on real worktrees, which the driver's unit tests on `fakeWorktrees` and the recorded manager tests show in two halves; the check step also started the real `node`.
- **A fake git that does what git does to the files itself:** it would be a second git written by hand; the recordings hold what git wrote, so the fake only replays it.
