# 0515. A changed test helper reaches only the test files that import it

Date: 2026-12-03 · Status: Accepted · Amends [0241](0241-each-test-runs-at-the-stage-where-it-pays-the-check-runs-the-test-files-a-change-reaches.md) and [0249](0249-the-push-gate-runs-no-tests.md) (a change to `test/helpers/` reaches the test files whose relative imports lead to it, where it reached every test file before). · Amended by [0525](0525-a-changed-generated-schema-reaches-only-the-test-files-that-read-the-schemas.md) and [0540](0540-green-runs-the-tests-closest-to-the-change-and-the-pull-request-s-ci-stays-the-full-gate.md)

## Context
ADR 0241 made a change to `test/helpers/` reach every test file, like a change to `scripts/` or the package files. The test rules ask the Gauger to put shared shapes in `test/helpers/`, so most batches add or change a helper, and each then ran every unit, property and chaos test file at green: Brewery batch #84 (#1315) took 21.6 minutes there on 2026-12-03 with `testChanged` set.

A helper is not read the way the package files are: nothing loads one by a command line's `--import`, a path in a string or a dynamic specifier. The `--import` preloads of the test command are under `scripts/`, which still reaches every test file.

## Decision
- **A change to a file under `test/helpers/` reaches the test files that import it, directly or through other files**, by the relative-import chain a change under `src/` follows.
- **A change to the package files, `tsconfig.json`, `scripts/`, `test/fixtures/` or any other file that is not TypeScript outside the docs still reaches every test file.**

## Consequences
- A helper only one test file imports runs that file, not the suite.
- A change to `test/helpers/real-claude.ts` reaches only the opt-in integration tests that import it, where it reached every one of them.
- A helper that a future test loads by a path in a string, or in a way the import reading does not follow, is not reached by its change: it goes under `scripts/` or `test/fixtures/`, or the reading learns the form.

## Alternatives considered
- **Keep the rule and speed the tests.** The cost is the number of files a small helper change runs, not their speed.
