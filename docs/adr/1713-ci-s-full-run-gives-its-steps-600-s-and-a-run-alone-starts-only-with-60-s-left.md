# 1713. CI's full run gives its steps 600 s, and a run alone starts only with 60 s left before the deadline

Date: 2026-12-09 · Status: Accepted · Amends [0035](0035-the-process-runner-kills-at-an-output-limit.md) and [0249](0249-the-push-gate-runs-no-tests.md) (the 300 s step deadline, for CI's full run) and [0089](0089-a-file-over-the-test-budget-is-measured-again-alone.md) (when a run alone may start)

## Context
Each step of `npm run check` gets 300 s (`STEP_TIMEOUT_MS` in `scripts/check.ts`), CI's `npm run check -- --all` included, inside a job limit of 20 minutes.
Measured on 2026-12-09 over 22 main runs and 117 pull request legs: a passing check step took up to 284 s, `npm test` alone 267–273 s, and four main runs and two Windows pull request legs died at `npm test (timed out after 300 s)` with no failing test.
The suite grew from 446 unit test files on 2026-12-01 to 818, and each file is its own node process with coverage.
ADR 0089 assumed that the runs alone of the budget reporter (90 s to start them, 60 s for the last) fit in the 300 s with `npm test`'s own run, and that stopped being true: run 48390303494 finished the suite at 292 s and was killed during a run alone.

## Decision
- **CI's full run gives every step 600 s.** `stepDeadlineMs` in `scripts/check.ts` gives 600 s when `CI` is set and not empty and the run is the full one (`--all`, every test file with coverage), and 300 s otherwise: a local `npm run check -- --all`, the test files a change reaches, and the push gate's `--no-tests` keep 300 s, so the gate's 540 s check deadline ([ADR 0249](0249-the-push-gate-runs-no-tests.md)) still lies after its steps' own.
  600 s holds today's suite (up to about 300 s) with its 90 s and 60 s of runs alone, and leaves the job's 20 minutes room for the steps after it.
- **A run alone starts only with at least 60 s left before the step's deadline.** The budget reporter counts from its own start, a moment after the step's, and knows CI's deadline as the constant `CI_STEP_DEADLINE_MS`, which `scripts/check.ts` also reads.
  This holds beside the 90 s window and for every run alone, repeats of one file included.
  A file left out keeps the run's reading and fails, saying `not run alone: less than 60 s left before the check step's deadline`.

## Consequences
- A CI run whose suite takes 290 s and has one file over the budget passes when that file is within it alone, instead of timing out.
- A step that hangs in CI is killed after 600 s instead of 300 s.
- A file over its limit in a suite that ran past 540 s fails without a run alone: its reading in the run is all there is.
- The reporter's start lies a moment after the step's, so with a suite near 540 s a run alone that used its whole 60 s could still be killed with the step.

## Alternatives considered
- **600 s for every `--all` run:** a contributor's local `--all` would wait twice as long for a hung step, for a suite that CI runs.
- **Count the 90 s window from the step's start:** the deadline is what the run alone must respect, and the window alone does not know it.
