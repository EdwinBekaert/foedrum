# 0540. Green runs the tests closest to the change, and the pull request's CI stays the full gate

Date: 2026-12-03 · Status: Accepted · Amends [0513](0513-foedrum-s-own-testchanged-is-a-script-that-writes-a-tap-report-and-lcov-in-the-checkout-tmp.md) (which test files `scripts/test-changed.ts` runs), [0515](0515-a-changed-test-helper-reaches-only-the-test-files-that-import-it.md) (a changed helper reaches through helpers only, for green) and [0241](0241-each-test-runs-at-the-stage-where-it-pays-the-check-runs-the-test-files-a-change-reaches.md) (the reach has two depths: the whole chain for `npm run check`, one step for green)

## Context
Green's test run, `node scripts/test-changed.ts --base {base}` (ADR 0513), ran every test file a change reaches through the whole chain of relative imports (ADR 0241).
Most of Foedrum's unit test files use the serve and brew fixtures in `test/helpers/`, which import the driver and through it nearly every engine module, so a change to one engine file reached 70–80 % of the suite.
On 2026-12-03, Brewery #85's green ran 1,003 top-level tests in 1,246 s of CPU and #86's 1,144 in 1,331 s, against about 1,367 s for the whole suite; beside other greens on one laptop that took 14–26 minutes per green and ran into the step's 30-minute deadline (#1383).
The pull request's CI runs every test with coverage on every push, in 6–9 minutes on GitHub's machines.

## Decision
- **Green is a development loop, not the full gate** (decided with the maintainer on 2026-12-03). `scripts/test-changed.ts` runs the test files closest to the change; the pull request's CI stays the full gate.
- **The files closest to the change** (`affectedTests` with `reach: 'direct'`, `scripts/affected-tests/core.ts`):
  - every test file the change adds or changes;
  - every test file whose own imports name a changed file: one step, never through a module or a fixture between;
  - for a changed file under `test/helpers/`, the test files that import it or a helper that imports it, followed through helpers only;
  - for a changed generated schema, the files that read the generated folder (ADR 0525) and those that import one directly.
- **What reaches every test file still does**: the package files, `tsconfig.json`, `scripts/`, `test/fixtures/` and any other file that is not TypeScript outside the docs and the generated schemas.
- **`npm run check` keeps the whole chain** (`reach: 'chain'`, the default), so a hand session still runs every test file a change reaches before it pushes.
- **The uncovered-line check stays as it is** (ADR 0274): green's LCOV now covers only the files closest to the change, so a changed line that only a far test runs reads as uncovered, and the batch goes back for a test that runs it directly, which the Gauger's and the Cellarman's prompts already ask for.

## Consequences
- Measured on the two batches' own changes (`git diff $(git merge-base 665008a14 <head>) <head>`), with each test file's CPU from a full run (Brewery #91's):
  - #85 (`1702f2a9`, 24 changed files): the whole chain 367 test files, 1,170 s of CPU; the closest 33 files, 135 s.
  - #86 (`aee1812b`, 20 changed files): the whole chain 428 test files, 1,257 s; the closest 81 files, 390 s.
- A failure only a far test finds is found by the pull request's CI, after the batch is on tap, not at green; the batch then goes back along its pull-request route (ADR 0219).
- A Brewery that runs Foedrum needs nothing by hand: its `testChanged` line runs `scripts/test-changed.ts`, which reads the reach in its core.

## Alternatives considered
- **A test map of coverage per test file** (#1369): exact, but needs a reach map kept up to date; dropped by the maintainer for the one-step reading.
- **Keeping the whole chain and speeding the tests**: #1355–#1358 do that too, but cannot bring 70–80 % of the suite within a green's budget.
