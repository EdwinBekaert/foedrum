# 1644. The serve end-to-end test runs on the fakes, and no test starts the real gh

Date: 2026-12-07 · Status: Accepted · Amends [0046](0046-only-the-runners-settings-the-init-check-and-a-line-by-line-stream.md) (the fake Messages API in `test/integration/fake-messages-api.ts`), [0063](0063-foedrum-serve-its-configuration-and-wiring.md) (`test/integration/serve.test.ts` running `foedrum serve` as a process), [0073](0073-github-only-through-gh-s-own-login.md) (the opt-in serve test reaching its fake GitHub through `gh`), [0086](0086-the-test-layer-guard-refuses-integration-tests-that-can-start-the-real-gh.md) (`REAL_GH_EXCEPTIONS` holding the serve test, and `fake-github-over-gh.ts` naming `GH_CONFIG_DIR`), [0097](0097-npm-run-demo-is-a-script-on-serve-s-seams-with-the-tests-fakes.md) (the alternatives that name the serve test and `fake-github-over-gh.ts`), [0121](0121-the-m1-end-to-end-test-runs-nip-through-serve-with-real-git-and-checks-and-faked-github-and-brewers.md) (the fake Messages API and the opt-in serve test run as a program), [0399](0399-ci-runs-the-tests-against-the-installed-claude-with-a-claude-pinned-in-a-lockfile-of-its-own.md) (the fake Messages API standing in for the model), [0551](0551-nip-test-ts-goes-and-the-demo-is-the-end-to-end-proof.md) (serve's claude runner still run by `serve.test.ts`), [1583](1583-the-one-step-brew-through-the-attempt-plans-runs-on-the-fakes.md), [1595](1595-the-read-guard-s-hook-command-links-and-short-names-are-tested-in-process.md) and [1614](1614-the-lockfile-refresh-runs-on-the-fakes-and-git-s-recorded-answers.md) (`fake-messages-api.ts` staying), [1618](1618-the-claude-runner-s-real-claude-tests-run-on-the-fakes.md) (`fake-messages-api.ts` staying, and `serve.test.ts` as the one test against the real `claude`) and [1620](1620-the-github-client-s-gh-transport-is-tested-on-recorded-gh-output.md) (`fake-github-over-gh.ts` staying, and the opt-in serve test still running gh against the fake) · Amended by [1669](1669-no-test-opts-in-to-the-real-claude-and-ci-installs-none.md)

## Context
`test/integration/serve.test.ts` ran `foedrum serve` as the real program on a throwaway Brewery, only with `FOEDRUM_REAL_CLAUDE=1` (ADR 0057), so only in CI's real-claude job.
A labelled issue was ordered and routed from a local fake GitHub that the real `gh` reached with a synthetic login of the test's own (`test/integration/fake-github-over-gh.ts`, ADR 0073); the real claude runner brewed one step against the fake Messages API (`test/integration/fake-messages-api.ts`) in real attempt worktrees of a clone; the pull request was opened and the batch's events pushed back to the Brewery's state branch.
It was the last test that named `FOEDRUM_REAL_CLAUDE` and the one entry of `REAL_GH_EXCEPTIONS` in `scripts/check-test-layers.ts` (ADR 0086).
#1419 aims at no test starting a tool.

Nearly every assertion of Foedrum's code in it was a unit test's already: the event sequence to on tap, the plan's prompt, the push to the bottle branch and the pull request (`test/unit/serve.test.ts`), the intake's ordering and routing lines and its read of the login (`test/unit/serve-intake.test.ts`), the pull request's body (`test/unit/pull-request-actions.test.ts`, `handover.test.ts`), the order's text in nonce tags (`test/unit/attempt-plans.test.ts`), and the state branch's flush (`test/unit/state-branch-git.test.ts` on recorded git output).
Not held was that serve's loop joins them: a labelled issue read by the intake reaching the brewer's prompt, and the batch's events and out doc reaching the state branch's remote through serve's own flush.

## Decision
- **`test/integration/serve.test.ts` is deleted.** The pull request lists each of its assertions with the unit test that holds it, or says it is not run any more.
- **What no unit test held is one composition test,** `test/unit/serve-one-step.test.ts`: `runServe` with an empty store brews one step from a labelled Brewery issue on `fakeGitHubApi`, the fake brewer runner (asking for each attempt's plan, as the claude runner does), `fakeWorktrees` and the in-memory state branch of `test/helpers/chaos-state-branch.ts`, to on tap, with the batch's events and out doc on the branch's remote.
  It passes on `main`, a regression test, and starts no process.
- **`fake-github-over-gh.ts` and `fake-messages-api.ts` are deleted:** nothing imports them any more.
  `test/fixtures/gh/client/README.md` says which commit to restore the fake GitHub from to record gh's answers again.
- **`REAL_GH_EXCEPTIONS` is empty.** The list and its report of an entry whose file has no finding stay, as the import check's `EXCEPTIONS` does: `CLAUDE.md` lets a reviewer accept a reason for one.

## Consequences
- No longer run anywhere:
  - the real `gh` over a synthetic login, reached through a proxy, with `GH_TOKEN` in serve's environment and never used: gh's own transport is tested on its recorded output (ADR 1620), and the token variables kept out of gh's environment by `test/unit/github-client.test.ts` and `github-client-recorded.test.ts`;
  - the real claude runner inside serve, against the fake Messages API: the runner is tested on recorded streams (ADR 1618);
  - `src/cli/main.ts` started as a program for `serve`: `serveFromCheckout` runs in `test/unit/serve-main.test.ts` with a canned runner;
  - serve's real git: the attempt worktrees of a clone, the push of the bottle branch to a bare origin, and the state branch pushed to the Brewery's origin.
    Each shell is tested on recorded git output (ADR 1456, ADR 0557, ADR 1470), and the demo still runs the attempt worktrees and the push through serve with real git ([end-to-end tests](../design/testing/end-to-end.md)).
- No test now starts the real `gh`, and none is left that `FOEDRUM_REAL_CLAUDE=1` runs.
  CI's real-claude job, `ci/claude/`, `test/helpers/real-claude.ts` and `FOEDRUM_REAL_CLAUDE` stay until a later piece retires them; the job finds no test to run and passes.
- CI's real-claude job loses its last file: at the base, 26.8 s on macOS on a push to `main`, and 21.8 s on Linux, 24.5 s on macOS and 29.8 s on Windows in the latest nightly run; the unit suite gains one test of about half a second.

## Existing Brewery
Nothing by hand: no Brewery file, setting or behaviour changes.

## Alternatives considered
- **Keep the file for the real `gh` and the real `claude` together:** what it showed beyond the unit tests is gh's and claude's behaviour, not Foedrum's code, and both are already tested on their recorded output.
- **Keep `fake-github-over-gh.ts` for recording gh's answers again:** a file no test imports goes stale unseen; the commit it last held is enough to restore it for a recording by hand.
