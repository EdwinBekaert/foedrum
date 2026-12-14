# 0513. Foedrum's own `testChanged` is `node scripts/test-changed.ts --base {base}`, which writes a TAP report and LCOV in the checkout's tmp

Date: 2026-12-03 · Status: Accepted · Amends [0242](0242-a-repository-can-name-a-fast-local-test-and-its-pull-request-checks-are-the-full-gate.md) (Foedrum's own `testChanged` line is this script, not `npm run check -- --base {base}`) · Amended by [0540](0540-green-runs-the-tests-closest-to-the-change-and-the-pull-request-s-ci-stays-the-full-gate.md), [0541](0541-the-cellarman-writes-a-failing-test-before-code-the-gauger-s-tests-do-not-reach-and-runs-testchanged-before-it-ends.md), [0544](0544-an-empty-tap-plan-and-an-empty-lcov-are-a-run-no-test-reached-and-green-and-the-printout-name-its-lines.md) and [1530](1530-the-guard-scripts-integration-tests-go-and-their-commands-and-git-reads-are-unit-tests.md)

## Context
[ADR 0242](0242-a-repository-can-name-a-fast-local-test-and-its-pull-request-checks-are-the-full-gate.md) named `npm run check -- --base {base}` as Foedrum's own `testChanged`. That command runs the test files the change reaches ([ADR 0241](0241-each-test-runs-at-the-stage-where-it-pays-the-check-runs-the-test-files-a-change-reaches.md)), but also the typecheck, the lint and the guards, writes LCOV to `lcov.info` and no TAP report. The Brewery's test map reads the TAP report at `.foedrum/tmp/test-report.tap` and the coverage at `.foedrum/tmp/coverage.lcov`, so no line of the repository fitted, and the Brewery set none: every green ran the whole suite.

## Decision
- **`node scripts/test-changed.ts --base <commit>` runs the test files the change since `<commit>` reaches**, picked as `npm run check -- --base` picks them (`affectedInCheckout`), with the options of `npm test` (`scripts/with-checkout-tmp.ts`, the CPU time preload, a 300 s test timeout), a TAP report to `.foedrum/tmp/test-report.tap` and LCOV to `.foedrum/tmp/coverage.lcov`, and no coverage thresholds.
- **A change that reaches every test file runs every one, as `npm test` does; one that reaches none writes an empty passing TAP report and an empty LCOV and says so.** A change that cannot be read reaches every file.
- **`--base` is refused unless it is a full commit id**, as `scripts/check.ts` refuses it; both share one check.
- **The choice lives in `planTestChanged` in `scripts/test-changed/core.ts`**; the script only wires it.
- **The line is set by hand in the Brewery's `foedrum.jsonc`**, under the repository's `checks`: this change does not edit that file.

## Consequences
- `npm run check -- --base` stays as it was; it is no longer Foedrum's `testChanged`.
- A `testChanged` run still judges no module unreached and no freshness ([ADR 0280](0280-a-new-module-is-judged-unreached-only-on-a-passing-test-run.md), [ADR 0282](0282-a-stale-test-map-sends-back-the-change-that-made-it-and-the-maltster-surveys-a-new-one.md)); the pull request's CI stays the full gate.
