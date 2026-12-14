# 0540. Green runs the tests closest to the change, and the pull request's CI stays the full gate

Date: 2026-12-03 · Status: Accepted · Amends [0513](0513-foedrum-s-own-testchanged-is-a-script-that-writes-a-tap-report-and-lcov-in-the-checkout-tmp.md) (which test files `scripts/test-changed.ts` runs), [0515](0515-a-changed-test-helper-reaches-only-the-test-files-that-import-it.md) (a changed helper reaches through helpers only, for green) and [0241](0241-each-test-runs-at-the-stage-where-it-pays-the-check-runs-the-test-files-a-change-reaches.md) (the reach has two depths: the whole chain for `npm run check`, one step for green) · Amended by [0544](0544-an-empty-tap-plan-and-an-empty-lcov-are-a-run-no-test-reached-and-green-and-the-printout-name-its-lines.md), [1385a](1385a-a-lister-prints-the-src-files-no-unit-property-or-chaos-test-imports.md), [1477](1477-a-later-green-reads-its-change-from-the-tree-an-earlier-green-passed.md) and [1856](1856-a-test-run-past-the-command-line-limit-runs-every-test-file.md)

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
  - for a changed generated schema, the files that read the generated folder and the test files whose imports lead to one of them, through the whole chain, as ADR 0525 says;
  - for a changed code file with no test that imports it itself (or, for a helper, through helpers), its whole chain, that file's only (decided with the maintainer on 2026-12-03), so green never passes a changed code file on no test; it is asked of each file alone, so a test the batch added that reaches the file through a module does not spare it.
- **What reaches every test file still does**: the package files, `tsconfig.json`, `scripts/`, `test/fixtures/` and any other file that is not TypeScript outside the docs and the generated schemas.
- **`npm run check` keeps the whole chain** (`reach: 'chain'`, the default), so a hand session still runs every test file a change reaches before it pushes.
- **The uncovered-line check stays as it is** (ADR 0274): green's LCOV now covers only the tests it ran. A changed line of a file those tests load but do not run reads as uncovered, and the batch goes back for a test that runs it, which the Gauger's and the Cellarman's prompts already ask for; a changed file no test in the run loads is listed as not loaded, which fails nothing, and the chain above gives it a test run.

## Consequences
- Measured on the two batches' own changes (`git diff $(git merge-base 665008a14 <head>) <head>`), with each test file's CPU from a full run (Brewery #91's):
  - #85 (`1702f2a9`, 24 changed files, each with a closest test): the whole chain 367 test files, 1,170 s of CPU; green now 33 files, 135 s.
  - #86 (`aee1812b`, 20 changed files): the whole chain 428 test files, 1,257 s; green now 374 files, 1,180 s, because `src/schemas/github.ts` has no test that imports it and so gets its chain of 373 files. Without that fallback the closest files were 81, 390 s.
- About 25 files under `src/` have no test that imports them itself; a change to one runs its whole chain at green until #1385 gives it one.
- A failure only a far test finds is found by the pull request's CI, after the batch is on tap, not at green; the batch then goes back along its pull-request route (ADR 0219).
- A Brewery that runs Foedrum needs nothing by hand: its `testChanged` line runs `scripts/test-changed.ts`, which reads the reach in its core.

## Alternatives considered
- **A test map of coverage per test file** (#1369): exact, but needs a reach map kept up to date; dropped by the maintainer for the one-step reading.
- **Keeping the whole chain and speeding the tests**: #1355–#1358 do that too, but cannot bring 70–80 % of the suite within a green's budget.
