# 1808. A mutant its own test files do not catch survives, with no run of the whole check

Date: 2026-12-12 · Status: Accepted · Amends [0489](0489-brett-s-mutants-run-the-tests-brett-names-with-no-baseline-coverage-run.md) (a survivor's confirming run) and [1759](1759-brett-judges-a-confirming-run-against-one-unmutated-whole-check-runs-test-files-only-and-cuts-kept-verdicts.md) (the one unmutated whole check per step)

## Context
A mutant that survived its own test files got one run of the whole `test` check with its edit, judged against one unmutated run of the whole check per step (ADR 0489, ADR 1759), since a test outside its files might catch it.
On the maintainer's laptop, with seven batches brewing, one whole-check run takes over 16 minutes, and the mutants step has 20.
On 12 December batch 322-1 spent four of its eight mutants attempts 19 minutes each: a whole-check run was cut off at the deadline, the survivor ended not judged, and the mutants after it never ran. The attempts with no survivor took 3 to 5.5 minutes.

## Decision
- **A mutant its own test files do not catch is `survived`.** The step runs no unmutated whole check and no confirming run.
- A test further off that would catch the mutant is no test of this code: trusting a catch that far away is the loose design the mutants step exists to show. In the fix round the batch names or adds the test that catches it.

## Consequences
- A step with a survivor ends in the minutes its mutants take, and every mutant is judged.
- A survivor a test outside its files would have caught is now a finding; the fix round answers it with that test.
- A run's missing test kills again in every run, as no run leaves out files of its baseline any more (`judgeRun`'s `missingKills` is gone).
- Existing Brewery: nothing to change. Serve's next start runs the step this way.
