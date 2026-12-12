# 1788. A brewer's own test run takes a check slot while it runs

Date: 2026-12-11 · Status: Accepted · Amends [0526](0526-a-brewery-caps-how-many-check-steps-run-at-once.md) (a brewer's own test run is counted, and waits for the cap) and [1399](1399-foedrum-status-counts-the-check-slots-as-the-driver-does-and-names-the-cap-serve-runs-with.md) (`foedrum status` counts it beside the check steps)

## Context
`checkConcurrency` ([ADR 0526](0526-a-brewery-caps-how-many-check-steps-run-at-once.md)) caps the check steps that run at once, and Brett's runs.
A brewer also runs tests inside its own session: the Cellarman and the Gauger run their `testChanged` line, `node scripts/test-changed.ts --base <commit>` ([ADR 0541](0541-the-cellarman-writes-a-failing-test-before-code-the-gauger-s-tests-do-not-reach-and-runs-testchanged-before-it-ends.md)).
Those runs were not counted.
On 11 December two Cellarmen ran it at the same time, each starting about twelve test workers: the laptop sat at 100% CPU for over 20 minutes and a batch passed its mutants deadline.
On 25 October six sessions made the push gate time out the same way.

## Decision
- **A brewer's own run of its `testChanged` line takes a check slot while it runs, and waits for one when the cap is reached.**
  The cap is the one place that says how much test work the machine takes at once, so a run joins it rather than a second rule.
  A run takes a free slot at once and does not queue behind the check steps that wait; it waits only while the running checks, merged-tree checks and other test runs take every slot (`mayStartTestRun`, `src/engine/check-slots.ts`).
- **The slot is a lock file** in the work root, `test-runs/<owner>.lock`, taken through `takeFileLock` as the driver locks are (`lockTestRun`, `src/engine/test-run-slots.ts`): the session's process holds it while its tests run, and the operating system frees it when that process dies, so no run holds a slot after a crash.
  A brewer's session has no event of its own to record a slot with, and `foedrum status` reads the locks held (`testRunsHeld`), as it reads the driver locks.
  A run removes its file when it releases the slot, so the folder holds a file only for a run that is going on, or one a crash left; each look opens every file, and that count stays small.
- **The driver counts the runs held**, read once for each tick (`DriverOptions.testRuns`, filled from `testRunsHeld` of the work root), so a check step and the check of a merged tree wait while the runs take every slot, as they do for the check steps that run.
- **The wait has a deadline**: `awaitTestRunSlot` looks at the slots every 5 seconds and fails with an error that names the time it waited until, 30 minutes after it began, so a run never waits for ever.
- **The run takes the slot in `scripts/test-changed.ts`** (`gateTestRun`, `src/cli/test-run-gate.ts`), around its `node --test` child. The driver adds two variables to a brewer's session only, `FOEDRUM_BREWERY_DIR` and `FOEDRUM_TEST_RUN_OWNER` (`<step>-<batch>-<attempt>`), after the brewer's environment is built, and an agent's settings may not set them; a check step's environment has neither, so its run, which holds a slot as a check, takes no second one and never waits for itself.
  With both set, the script reads the Brewery's files and its store for reading only, counts the slots as `foedrum status` does, waits, takes the lock and frees it when the tests end.
  Only a repository whose `testChanged` line is this script takes a slot: the engine does not wrap another line.
- **A run that cannot read the Brewery goes on without a slot**: where the store, the Brewery's files or the work root cannot be read (a sandbox that hides the Brewery's folder), or the lock cannot be taken, the script says one line, `test run: no check slot taken (<reason>)`, and runs the tests. It never waits for what it cannot see.
- **`foedrum status` and the watch board count the runs held** among those that run (`CheckSlots.testRuns`, `runningChecks`): a check that waits says `waits for a check slot (2 of 2 running)` with a test run among the two.
- **A cap is a slot count, not a worker count.** The other way, a worker count that shares the machine, was not chosen: a run's workers are one per test file, and the share would have to be recomputed as other runs start and end, which a slot does by waiting.

## Consequences
- A Brewery without `checkConcurrency` is unchanged: no cap, no wait.
- A brewer's test run can wait behind the checks that hold every slot, so its session takes longer under a cap of one; the wait is bounded by its deadline.
- Two processes that see the same free slot can both take it, as two drivers can with a check ([ADR 0526](0526-a-brewery-caps-how-many-check-steps-run-at-once.md)); each looks again before its next run.
- A session whose sandbox hides the Brewery's folder runs its tests uncounted, with the one line above; the cap holds only for the runs that can see it.
- A run that a crash killed leaves its lock file, which counts for nothing while no process holds it.

## Alternatives considered
- **A worker count for the brewer's run** (`--test-concurrency`, shared among the runs): see above; and `TEST_COMMAND` is shared by `npm run check`, so a count there changes every test run.
- **An engine check line before the brewer's end instead of the brewer's own run**, which [ADR 0541](0541-the-cellarman-writes-a-failing-test-before-code-the-gauger-s-tests-do-not-reach-and-runs-testchanged-before-it-ends.md) left for later on its cost: the brewer still runs its own tests while it works.
