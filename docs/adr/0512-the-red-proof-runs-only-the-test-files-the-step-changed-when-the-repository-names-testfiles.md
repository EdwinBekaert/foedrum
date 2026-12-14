# 0512. The red proof runs only the test files the step changed when the repository names testFiles

Date: 2026-12-03 · Status: Accepted · Amends [0274](0274-the-red-proof-reads-line-coverage-of-the-change-and-a-test-map-not-test-names.md) (the red proof runs the confirmed `test` line once and reads every module's reports and coverage) and [0242](0242-a-repository-can-name-a-fast-local-test-and-its-pull-request-checks-are-the-full-gate.md) (the red proof keeps the full `test`) · Amended by [1345](1345-a-test-area-marks-a-test-file-by-its-folder-in-the-files-only-red-proof.md)

## Context
The red proof ran the repository's whole `test` check to see a handful of new tests fail.
For Foedrum that is about 12,000 tests with coverage: on 2026-12-02 a red run took 17 to 25 minutes (Brewery #77, 3 runs), and with seven batches brewing it was killed at the step's deadline on #84, #87 and #89 within half an hour (#1335).
The repository already names a line that runs only given test files: `checks.testFiles` with `{files}` ([ADR 0431](0431-brett-s-mutants-on-node-run-only-the-test-files-that-reached-their-line.md)), which Brett's mutants use ([ADR 0489](0489-brett-s-mutants-run-the-tests-brett-names-with-no-baseline-coverage-run.md)); a kind's run takes only the changed files of the kind ([ADR 0430](0430-green-runs-the-changed-test-files-of-the-test-kinds-the-test-check-does-not-run.md)).

## Decision
- **With `testFiles` set, the red proof runs that line once over the test files the proven step added or changed**, instead of `test`: files in a module's test area whose name marks a test (`test` or `spec`, or `tests` or `specs`, between separators; or a `Test(s)` or `Spec(s)` suffix right before the extension), never a fixture or a helper, nor a data file such as `a.test.json` or `a.test.ts.snapshot`, which a runner would report as a failing test, and never a kind's file, which keeps its own run ([ADR 0430](0430-green-runs-the-changed-test-files-of-the-test-kinds-the-test-check-does-not-run.md)). One line holds the files of every module. A repository with no `testFiles` runs `test` as before.
- **A step whose only changed test files are a kind's runs no `test` line**, only the kind's.
- **A path a command line cannot carry as one word fails the step before any run**, as a kind's does.
- **A round the Cellarman sent back** ([ADR 0474](0474-a-gauger-round-the-cellarman-sent-back-that-only-updates-older-tests-is-proven-by-passing.md)) and a changed test file of a kind follow the same run.
- **What the verdict reads, from that run's reports.** No bail-out; no load error in the run's output or reports; a failing test in a changed test file; no skip in an added line. The rule that every module the base's map lists wrote its reports now covers the modules whose test files the run named, by their test report: a module the run did not name is not read, and a files-only run writes no coverage, so none is asked of it.
- **A load error elsewhere** (a file the step did not touch that no longer loads) is not the red proof's to find: the green step, which runs the reached tests, and the pull request's full CI find it.

## Consequences
- A red proof runs the few files the step changed, not the whole suite, so it no longer hits the step's deadline when several batches brew.
- A step that changed only inline code of a module whose tests are `inline`, or a test file whose name marks no test, names no file to run and is refused as having no failing test; the red proof does not run `test` for it.
- **Brewery migration:** none: a Brewery whose repository names `testFiles` gets the faster run when the engine is restarted with a pull.
