# 1555. The npm audit, deps:sync and push gate real-process tests go, and the shells are tested on recorded answers

Date: 2026-12-06 · Status: Accepted · Amends [0021](0021-unit-tests-spawn-no-processes.md) (the integration tests that catch stale npm fixtures), [0119](0119-npm-audit-runs-once-per-ci-run-with-one-retry-on-an-outage.md) (the tests read npm's recorded output and the integration test shows the installed npm still answers so), [0246](0246-the-push-gate-reads-option-prefixes-git-s-configuration-branch-names-and-the-starting-directory.md) (the precheck integration tests and their `CLAUDE_PROJECT_DIR`) and [0252](0252-the-push-gate-is-a-pre-filter-a-reader-and-a-pure-core-beside-a-thin-hook.md) (the integration test of what a call the pre-filter lets go loads)

## Context
`test/integration/npm-audit.test.ts` ran the real `npm audit --omit=dev --json` against an advisory endpoint on `127.0.0.1`, `deps-sync.test.ts` ran `npm run deps:sync`'s script on a stale tree, and `precheck.test.ts` ran the push gate as a process, with real git, real files and the hook's bash line.
Each started a tool as a process; #1419 aims at no test doing so.
Unit tests already held most of their assertions through the shells' injected runners.

## Decision
- **Each of the 21 tests is held by a unit test or named below as not run.** The pull request lists where each is held.
- **npm's answers are recorded once** in `test/fixtures/npm-audit/`, whose `README.md` gives the npm version, the command and how to record again; `test/unit/npm-audit-fixtures.test.ts` checks that it names every answer.
- **`deps:sync`'s printing is a function.** `syncReport` in `scripts/deps-sync.ts` adds the `deps:sync: ` prefix and turns a throw into the one `deps:sync failed: ` line; `printSyncWhenMain` prints what it returns only when the file is the script run, and the script's last line calls it with the real runner, as `scripts/affected-tests.ts` does. `test/unit/deps-sync-report.test.ts` and `test/unit/deps-sync-main.test.ts` run them with a fake runner.
- **The push gate's wiring is a function.** `runHook` in `scripts/precheck.ts` hands the policies their ten dependencies from a `Machine` (the environment, the platform, and the runners that start git, gh and npm); `runHookWhenMain` reads the input, writes stderr and sets the exit code only when the file is the script run. `test/unit/precheck-wiring.test.ts` runs them with fake runners and a project of its own, so a dependency dropped or swapped fails a test. Only the real runners the script passes (loaded lazily, so a call that names neither git nor gh loads nothing) are not run by any test.
- **The pre-filter's load graph is read from the imports.** `test/unit/precheck-load-graph.test.ts` reads `scripts/precheck.ts`'s import statements: the pre-filter is its only static import and imports nothing, no dynamic import runs at the top level, and none comes before the command passed the pre-filter a second time.
- **A character split across two chunks of stderr** is held in `test/unit/platform-processes.test.ts`.
- The three integration files and `test/fixtures/npm-cli-stub.ts`, which only they used, are deleted.

## Consequences
- No test starts npm, node or bash for these shells.
- When npm changes the shape of its audit answers, no test fails on its own: recording again by hand shows it, and `readAudit` fails closed on an answer it cannot read, as ADR 0119 decided. `npm run audit:advisories` in CI still runs the real npm on every run.
- When git changes what `git symbolic-ref -q HEAD` exits with, or the output of `git config -z --get-regexp`, `git log` or `git diff`, no test fails on its own: the gate's unit tests use hand-written git answers, as before the move.
- The hook's bash line is no longer run by any test: that it fails closed when the script is missing or crashes, that it passes the gate's own exit 2 through, and that it ignores `npm_execpath` for the check are held only by the settings line being pinned as an exact string in `test/unit/precheck.test.ts` and by `npmCheck`'s unit tests.

## Existing Brewery
Nothing by hand: no Brewery file, setting or behaviour changes.

## Alternatives considered
- **Keep one integration test per file:** each would still start a tool, and the recorded answers hold the same facts.
- **Move the hook's bash line into a tested function:** the line is bash, which no unit test may start; pinning it as a string is what a test can hold.
