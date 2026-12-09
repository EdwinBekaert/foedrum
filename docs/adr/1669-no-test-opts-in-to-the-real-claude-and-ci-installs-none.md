# 1669. No test opts in to the real claude, and CI installs none

Date: 2026-12-09 · Status: Accepted · Amends [0057](0057-real-claude-tests-are-opt-in-and-claude-proofs-leave-the-suite.md) (tests of Foedrum's code against the real `claude`, opt-in with `FOEDRUM_REAL_CLAUDE=1` through `test/helpers/real-claude.ts`), [0399](0399-ci-runs-the-tests-against-the-installed-claude-with-a-claude-pinned-in-a-lockfile-of-its-own.md) (CI's `real-claude` job, the `claude` pinned in `ci/claude/` and its Dependabot entry, and `DEPENDENCIES.md`'s CI-only tools), [0407](0407-a-pull-request-asks-for-one-macos-job.md) (the `real-claude` job's legs on a pull request and on a push to `main`), [0241](0241-each-test-runs-at-the-stage-where-it-pays-the-check-runs-the-test-files-a-change-reaches.md) (`scripts/affected-tests.ts --real-claude`, which [0399](0399-ci-runs-the-tests-against-the-installed-claude-with-a-claude-pinned-in-a-lockfile-of-its-own.md) added), [0004](0004-built-in-first-dependency-policy.md) (a tool CI alone installs, recorded apart from the admitted packages), [1618](1618-the-claude-runner-s-real-claude-tests-run-on-the-fakes.md) and [1644](1644-the-serve-end-to-end-test-runs-on-the-fakes-and-no-test-starts-the-real-gh.md) (the job, `ci/claude/`, the helper and the switch staying until a later piece)

## Context
ADR 0057 made the tests of Foedrum's code against the installed `claude` opt-in, with `FOEDRUM_REAL_CLAUDE=1`, and ADR 0399 had CI opt in, in a `real-claude` job with a `claude` pinned in `ci/claude/`.
ADR 1618 moved the claude runner's tests onto the fakes, and ADR 1644 the serve end-to-end test, the last file that imported `test/helpers/real-claude.ts`.
Since then the job finds no test to run and passes: on 2026-12-09 it took 12 s on Linux and 35 s on Windows on a pull request, and 15 s to 31 s per leg on a push to `main`, to list nothing.
What stays is the switch, the helper and its unit test, `affected-tests.ts --real-claude` and `--all`, the job, the pinned `claude` with its lockfile and Dependabot entry, and `DEPENDENCIES.md`'s section on it.
#1419 aims at no test starting a tool.

## Decision
- **No test runs against the real `claude`, and none opts in.** `test/helpers/real-claude.ts`, its test and `FOEDRUM_REAL_CLAUDE` are deleted.
  The rest of ADR 0057 holds: whether `claude` itself works is not tested, and no test needs `claude`'s login or spends tokens.
  The claude runner is tested on the fake stream process and claude's streams recorded in `test/fixtures/claude-stream/` (ADR 1618).
- **CI installs no `claude`.** The `real-claude` job, `ci-ok`'s need of it, `ci/claude/` and its Dependabot entry are deleted, and `DEPENDENCIES.md` has no CI-only tools left to record.
- **`scripts/affected-tests.ts` takes only `--untested`.** `--real-claude` and `--all`, which only went with it, are refused as options it does not know; its lister of the opted-in integration tests is deleted, and `affectedByChange` takes no test-file predicate, since only that lister passed one.

## Consequences
- A new Claude Code version reaches no CI run: whether Foedrum still works with it is left to a later validation of that version (#1419's plan review), as ADR 1618 says.
- ADR 0057's consequence that a change to the claude runner should be run with `FOEDRUM_REAL_CLAUDE=1` before it is merged no longer holds: the runner's tests run in every `npm test`.
- A CI run loses the `real-claude` legs: two on a pull request, three on a push to `main` and in the nightly run, each 12 s to 35 s of a runner on 2026-12-09.
- The unit suite loses `test/unit/real-claude.test.ts` and the lister's tests; the changed unit files take about 0.4 s of CPU time less, alone, within their noise. No integration test changes.
- On a developer's machine nothing changes: no test started `claude` there either.

## Existing Brewery
Nothing by hand: no Brewery file, setting or behaviour changes.
The repository's required check stays `ci-ok`.

## Alternatives considered
- **Keep the switch and the job for a later test against the real `claude`:** a switch that no test reads and a job that runs nothing go stale unseen, and git history holds both should a later decision want them back.
