# 1890. A check Foedrum runs keeps normal priority

Date: 2026-12-15 · Status: Accepted · Amends [0054](0054-test-runs-below-normal-priority-and-review-runs-scoped-to-the-question.md) (which test runs lower their own priority)

## Context
Foedrum's test command lowers its own priority to below normal outside CI (`scripts/below-normal-priority.ts`, ADR 0054), so a developer's desktop keeps room for input while tests run.
A Brewery's checks run that same command, while the brewers' claude sessions run at normal priority, so every red and green test run waited behind them.
On 15 December this stopped batches seven times at their deadlines.
Measured on 15 December with 4 batches running, one red command (44 test files) started twice at the same moment: 67 s below normal, 23 s at normal priority, with the same 1,068 passed and 355 failed tests.
`CI` cannot be the switch: it also changes what the test budget reporter does (`scripts/test-budget-reporter.ts`).

## Decision
- **Every check run the engine starts gets `FOEDRUM_CHECK=1` in its environment**: setup, afterRules, test, testChanged, testMerged, integration and a scratch tree's test line, through the one function that builds a check's environment (`checksEnv` in `src/checks/setup.ts`).
- **`lowerPriority` leaves the priority as it is when `FOEDRUM_CHECK` is set and not empty**, as it does for `CI`.
- A person's `npm test` and `npm run check` still lower it.

## Consequences
- A Brewery's test runs share the processor with its brewers on equal terms, and a red or green run takes about its tests' time under load.
- A scratch tree's test line still starts below normal, because the engine starts it so (ADR 0413); the variable changes nothing there, since `lowerPriority` never raises a priority.
- Another repository's checks see `FOEDRUM_CHECK=1` too and may read it; nothing requires them to.
- Existing Brewery: nothing to change; serve's next start passes the variable, and a batch's check runs the script from its own worktree once its base holds this change.

## Alternatives considered
- **Set `CI` in a check's environment.** It also makes the test budget fail a file over its budget, which on a loaded laptop measures the load.
- **Lower the brewers' sessions instead.** A brewer's session would then wait behind a person's own work on the same machine, which ADR 0054 does not ask for.
