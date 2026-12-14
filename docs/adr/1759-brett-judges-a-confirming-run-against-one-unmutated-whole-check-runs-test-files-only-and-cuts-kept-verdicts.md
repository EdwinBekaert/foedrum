# 1759. Brett judges a confirming run against one unmutated whole check, runs test files only, and cuts kept verdicts

Date: 2026-12-10 · Status: Accepted · Amends [0489](0489-brett-s-mutants-run-the-tests-brett-names-with-no-baseline-coverage-run.md) (a survivor's confirming run is compared with one unmutated run of the whole check, a Brewery without `testFiles` makes one unmutated run and no confirming run, and only test files run) and [0441](0441-after-a-taster-s-round-the-mutant-step-tests-only-the-lines-the-round-changed.md) (the verdicts a round keeps are cut to what the step's event records) · Amended by [1808](1808-a-mutant-its-own-test-files-do-not-catch-survives-with-no-run-of-the-whole-check.md)

## Context
A re-review of the Brett step on 10 December found four faults.
- A survivor's confirming run of the whole check was compared with the unmutated run of the mutant's own files, so a test of another file that already failed had no baseline count and "killed" the mutant: real survivors were recorded killed.
- A Brewery without `testFiles` ran the whole suite for every run, yet each set of files got its own unmutated run and each survivor a confirming run that repeated the run it had just survived: about three whole runs per survivor.
- The batch's files in a test area were all named to the runner, helpers and fixtures too, so a mutant that named no test in a batch that changed only a helper was `notJudged` instead of `notCovered`. The red proof already leaves such files out ([ADR 0512](0512-the-red-proof-runs-only-the-test-files-the-step-changed-when-the-repository-names-testfiles.md)).
- A kept verdict carried forward round after round with no limit, so at about the 21st round the step's event, which holds 100 mutants, refused the record and the attempt's end was never written.

## Decision
- **One unmutated whole check judges the confirming runs.** The step runs the whole `test` check once on the unmutated tree, when its first survivor needs it, and every confirming run is compared with it. When it does not pass, the survivor is `notJudged` and no confirming run is spent.
- **A Brewery without `testFiles` runs the whole check once unmutated.** A scoped run whose end names no `files` ran the whole check: its unmutated run is the baseline of every set of files, and a survivor's run is the whole check already, so it gets no confirming run.
- **Only test files reach the runner, by the red proof's rule.** The batch's files and the files Brett names go through `namedTestFiles`: a helper, a fixture, a data file or a file of a test kind is left out, and a file Brett names that is one is named in the step's summary.
- **The kept verdicts are cut.** The verdicts a round keeps are cut, oldest first, so the attempt's records fit the step's event limit, and the summary says how many were left out.

## Consequences
- A survivor costs one more run of the whole check the first time, and no more for later survivors; a Brewery without `testFiles` spends one unmutated run and none per survivor.
- A test that already fails in the whole check kills nothing.
- A cut verdict is gone: its line is judged again only when a later round proposes a mutant of it.
- `namedTestFiles` is called without the repository's `testFiles` command, so a pytest module whose globs name no extension keeps every file of its test area that is no support file, where the red proof limits it to `.py` files.
- **Brewery migration:** none: the engine restarted with a pull reads the new rules.

## Alternatives considered
- **Compare the confirming run with the named files' baseline of the tests that ran in it:** a test that is not in the baseline cannot be told from a new failure.
- **Cut the newest kept verdicts:** the oldest are the furthest from the code the latest round changed.
