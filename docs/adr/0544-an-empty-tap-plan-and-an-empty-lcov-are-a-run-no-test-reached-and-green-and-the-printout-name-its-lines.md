# 0544. An empty TAP plan and an empty LCOV are a run no test reached, and green and the printout name the lines

Date: 2026-12-04 · Status: Accepted · Amends [0513](0513-foedrum-s-own-testchanged-is-a-script-that-writes-a-tap-report-and-lcov-in-the-checkout-tmp.md) (the empty reports of a change that reaches no test file are read, not refused) and [0541](0541-the-cellarman-writes-a-failing-test-before-code-the-gauger-s-tests-do-not-reach-and-runs-testchanged-before-it-ends.md) (an empty LCOV prints the lines of the change's code files, not nothing), and [0274](0274-the-red-proof-reads-line-coverage-of-the-change-and-a-test-map-not-test-names.md) and [0540](0540-green-runs-the-tests-closest-to-the-change-and-the-pull-request-s-ci-stays-the-full-gate.md) (a changed file an LCOV that lists no file leaves out fails line by line; it is not listed as not loaded)

## Context
For a change that reaches no test file, `scripts/test-changed.ts` writes the TAP report `TAP version 13`, `1..0` and an empty LCOV (ADR 0513). Foedrum's readers refused both: `parseTap` said "it has no TAP test point" and `parseLcov` said "it has no SF record". A change to code no test imports then failed green with "the coverage report … cannot be read" and not with the lines no test runs. The printout of ADR 0541 read an empty LCOV as nothing to name, so it was silent about a change green failed.

## Decision
- **The readers take the empty run.** `parseTap` reads the plan `1..0` as a run of no tests. `parseLcov` reads an empty or blank text as a report that lists no file. Every other text without a test point or an SF record stays refused, a plan `1..2` with no point (a run cut off) included. The script keeps writing the same two reports.
- **Green counts the lines.** `judgeCoverage` reads an LCOV report that lists no file, in a module whose coverage is LCOV, as a run no test reached: each line the change added in that code file is a line no test runs. A report that lists other files still leaves a file out as not loaded, and a Cobertura report that lists no file still has no executable lines (ADR 0288).
- **The printout names them too.** `untestedChangedLines` names each line added in a code file of the change (a `.js`, `.mjs`, `.cjs`, `.ts`, `.mts` or `.cts` file) when the LCOV lists no file, in green's words. It has no test map, so it takes the file's extension for the code areas; a docs or data file prints nothing. A run that wrote no LCOV (ENOENT) still prints nothing.

## Consequences
- A change whose code no test reaches fails green with `N changed lines no test runs, all in src/a.ts: lines 1–3`, the same words the printout prints for it.
- A TAP report of a plan `1..0` is a run of no tests to every reader of TAP, the red proof's included, where it was refused as not TAP; it holds no failing test.
- The printout can name a file in a test or fixture folder that green lists as outside, as ADR 0541 already says of files outside the map's code areas.
- A report that lists no file is read after the paths are made relative to the worktree's root: an LCOV whose every `SF` path lies outside the root (a worktree under another path in a container) reads as one that lists no file too, and green then names every added line of the change's code as one no test runs, where it listed them as not loaded and failed nothing. The reader keeps no record of the files it left out, so it cannot tell the two apart.
- **Existing Brewery:** nothing must change by hand. Nothing before the first publish (M7) needs to keep reading the refusal.

## Alternatives considered
- **The script writes a report the readers already accept.** A TAP report with no test point is refused, so the script would write a made-up test point, and the LCOV an invented SF record: a report that claims a test ran. The readers' side says what happened.
- **A single reading of a missing file and an empty one.** A missing LCOV (ENOENT) means the run did not write one, which may be a failed run, so the printout stays silent there and names lines only for a file that is there and empty.
