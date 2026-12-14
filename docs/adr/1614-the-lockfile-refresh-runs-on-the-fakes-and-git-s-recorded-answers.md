# 1614. The lockfile refresh runs on the fakes and git's recorded answers

Date: 2026-12-07 · Status: Accepted · Amends [1583](1583-the-one-step-brew-through-the-attempt-plans-runs-on-the-fakes.md) (the real-claude test that still commits on an attempt's branch, `test/integration/claude-runner-lockfile.test.ts`) · Amended by [1618](1618-the-claude-runner-s-real-claude-tests-run-on-the-fakes.md) and [1644](1644-the-serve-end-to-end-test-runs-on-the-fakes-and-no-test-starts-the-real-gh.md)

## Context
`test/integration/claude-runner-lockfile.test.ts` ran the lockfile refresh after a release bump (ADR 0412) through the real brewer runner: the installed `claude` against the fake Messages API, a real clone whose attempt branch held the brewer's bump, and a process runner standing in for npm.
It ran only with `FOEDRUM_REAL_CLAUDE=1` (ADR 0057), so only in CI's real-claude job.
Its one test checked that the attempt ended succeeded, that npm ran once as `npm install --package-lock-only --ignore-scripts`, that the runner's own scratch tree committed the refreshed lockfile on the attempt's branch as Foedrum with the bump as parent, and that the branch's lockfile held the refreshed text.
#1419 aims at no test starting a tool; this one started claude and git.
`test/unit/claude-runner-lockfile.test.ts` already ran the refresh in the runner's shell on a recorded claude stream, with a fake scratch tree and a fake changed-paths list; `test/unit/merge-tree-git.test.ts` ran `openBranchCommit` on a fake git and on git's answers recorded in `test/fixtures/git/commit-reads/` ([ADR 1472](1472-the-commit-reading-shells-real-git-tests-go-and-they-are-tested-on-recorded-git-output.md)).
No unit test ran the two together: the runner's own git dependencies, `realRunnerDeps`, listing the changed paths and committing in a scratch tree, around the refresh.

## Decision
- **The refresh runs through `realRunnerDeps` on git's recorded answers.** `test/unit/claude-runner-lockfile.test.ts` gives the real runner's dependencies a git that answers from `test/fixtures/git/lockfile-refresh/release-bump.json`, recorded once by hand with fixed dates, its `README.md` saying how; only claude's stream (the recorded `success.jsonl`), the attempt's files and npm are fakes.
  It checks that the attempt succeeds, that npm runs once in the scratch tree as `npm install --package-lock-only --ignore-scripts`, that git hashes the lockfile npm wrote, that Foedrum authors the commit, that Foedrum's commit has the bump as parent and the branch moves from the bump to it, that every git call had a recorded answer and every recorded call was made, and that the scratch tree is gone.
- **What a replay cannot see is read around it.** A recorded git answers by a call's folder, arguments and input, whatever the files hold or the environment says, so the test reads the lockfile when git is asked to hash it, and the author `commit-tree` is given, Foedrum.
- `test/integration/claude-runner-lockfile.test.ts` is deleted.
  `test/integration/fake-messages-api.ts` stays: the other real-claude tests import it.
  The pull request lists each assertion of the deleted file with the test that holds it, or says it is not run any more.

## Consequences
- No longer run anywhere: the installed `claude` running an attempt whose plan has a refresh, and a real git making the scratch tree and the commit during a test.
  The second is git's behaviour on the commands Foedrum gives it, recorded once: when git changes its output, a recording again by hand shows it, as for the other recordings under `test/fixtures/git/`.
- ADR 1583's sentence that a real-claude test that stays commits on an attempt's branch no longer holds: no test against the real `claude` makes a commit now; a resumed session still runs in `test/integration/claude-runner-send-back.test.ts`.
- CI's real-claude job loses a test of about 4 s on macOS at the base, and 1.1 s on Linux and 5.1 s on Windows in the latest nightly run; the unit suite gains one test of a fraction of a second.

## Existing Brewery
Nothing by hand: no Brewery file, setting or behaviour changes.

## Alternatives considered
- **Keep the scratch tree a fake in the composition:** the unit test already did, so a second one would not reach the real `changedPaths` and `openBranchCommit` the deleted file ran.
- **Record the run through the real `claude`:** claude's stream is already recorded in `test/fixtures/claude-stream/`, and what claude does with a refresh is nothing: the refresh runs after it ends.
