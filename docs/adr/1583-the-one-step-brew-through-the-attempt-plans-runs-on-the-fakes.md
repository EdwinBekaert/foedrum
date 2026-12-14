# 1583. The one-step brew through the attempt plans runs on the fakes

Date: 2026-12-07 · Status: Accepted · Amends [0059](0059-attempt-plans-from-the-brewer-of-the-step.md) (a driver brewing a recipe from the Brewery's files with the real runner in `test/integration/attempt-plans.test.ts`) and [0074](0074-git-commit-grants-fixed-git-rules-and-done-needs-a-commit.md) (that file running a commit-producing brewer through the real `claude`, its commit and the divergence without one) · Amended by [1614](1614-the-lockfile-refresh-runs-on-the-fakes-and-git-s-recorded-answers.md), [1618](1618-the-claude-runner-s-real-claude-tests-run-on-the-fakes.md) and [1644](1644-the-serve-end-to-end-test-runs-on-the-fakes-and-no-test-starts-the-real-gh.md)

## Context
`test/integration/attempt-plans.test.ts` brewed one step end to end through `openDriver`, with the real claude runner, the attempt plans and real attempt worktrees over real git, a fake Messages API standing in for the model.
It ran only with `FOEDRUM_REAL_CLAUDE=1` (ADR 0057), so only in CI's real-claude job.
Its three tests checked a step from scheduled to Stuck at the pull request with its change committed, a brewer whose question is answered going on in the same session and worktree (ADR 0118), and a `done` without a commit going Stuck on a divergence (#196).
Each started claude and git.
#1419 aims at no test starting an external tool.
Most of what it checked was held already, piece by piece: the plan on hand-folded events in `test/unit/attempt-plans.test.ts` and `test/unit/attempt-plan.test.ts`, sessions, resumes and the missing code host in `test/unit/driver.test.ts`, claude's init, stdin and the commit count in `test/unit/claude-runner.test.ts` on recorded streams, the divergence's lane in `test/unit/brewing.test.ts`.
What no unit test held was the pieces together: a driver brewing a recipe loaded from the Brewery's files, each attempt planned by `createAttemptPlans` from the state that driver recorded.

## Decision
- **The composition runs on the fakes.** `test/unit/attempt-plans.test.ts` brews the one-step recipe from the Brewery's files through `openDriver`, with a runner that asks the attempt plans for each attempt's plan, as the claude runner does, then plays the fake brewer runner, in `fakeWorktrees`.
  Its three tests are the deleted file's three: the plan in the worktree and session the driver recorded, at the step's model, with the order in nonce tags and the out doc contract, and the batch Stuck at the pull request with no code host; the answer given to the session that asked, in its worktree, on its branch; and the divergence from the commit the worktree started at.
- **What claude itself does stays with the claude runner's tests on recorded streams.**
  The init's model and version, the prompt going on stdin and the commit count are `test/unit/claude-runner.test.ts`'s, read from `test/fixtures/claude-stream/`; the fake runner's end reports the session the plan asked for, as that runner's does.
  A second copy of them in the composition would test the recordings again, not the wiring.
- `test/integration/attempt-plans.test.ts` is deleted.
  `test/integration/fake-messages-api.ts` stays: the other real-claude tests use it.
  The pull request lists each assertion of the deleted file with the test that holds it, or says it is not run any more.

## Consequences
- No longer run anywhere: the real claude running `git add` and `git commit` through Bash in a real attempt worktree, the model's request bodies holding the prompt as claude sent it, and claude resending the asking run's conversation on `--resume`.
  Those are claude's and git's behaviour, which Foedrum does not test (ADR 0057); the git rules that allow the commit are `test/unit/attempt-plan.test.ts`'s, and the real-claude tests that stay still start a resumed session (`test/integration/claude-runner-send-back.test.ts`) and commit on an attempt's branch (`test/integration/claude-runner-lockfile.test.ts`).
- A one-step brew with a real claude is no longer one test's: when a new Claude Code version changes what the runner relies on, the remaining real-claude tests and the later validation #1419 names are where it shows.
- CI's real-claude job loses its slowest driver-level file (about 4 s on Linux, 9 s on macOS and 16 s on Windows), which ran on a pull request only when its change reached it, and the unit suite gains three tests of about a tenth of a second each.

## Existing Brewery
Nothing by hand: no Brewery file, setting or behaviour changes.

## Alternatives considered
- **Keep the file and add the unit tests beside it:** it would keep starting claude and git for assertions the unit tests now hold, against #1419.
- **Run the composition through the real claude runner on a fake stream process:** the runner's own tests already play the recorded streams through it; doing so here would add the runner's file writes and settings to a test of the driver and the plans, and test nothing more.
