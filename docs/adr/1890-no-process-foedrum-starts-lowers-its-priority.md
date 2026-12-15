# 1890. No process Foedrum starts lowers its priority

Date: 2026-12-15 · Status: Accepted · Amends [0054](0054-test-runs-below-normal-priority-and-review-runs-scoped-to-the-question.md) (test runs no longer lower their priority), [0413](0413-brett-s-scratch-tree-runs-start-below-normal-priority.md) (a scratch tree's test line no longer starts below normal) and [1814](1814-a-scratch-tree-s-setup-runs-at-normal-priority.md) (every run of a scratch tree is at normal priority, not its setup alone)

## Context
Foedrum's test command lowered its own priority to below normal outside CI (ADR 0054), so a developer's desktop kept room for input while tests ran, and the engine started a Brett step's scratch-tree test line below normal (ADR 0413).
A Brewery's checks run that same test command, while the brewers' claude sessions run at normal priority, so every red and green test run waited behind them.
On 15 December this stopped batches seven times at their deadlines.
Measured on 15 December with 4 batches running, one red command (44 test files) started twice at the same moment: 67 s below normal, 23 s at normal priority, with the same 1,068 passed and 355 failed tests.
A scratch tree's setup had already gone back to normal priority for the same reason: 177.6 s below normal against 11.7 s at normal (ADR 1814).

## Decision
- **No process Foedrum or its scripts start lowers its priority.** `npm test`, `npm run check`, `npm run test:integration`, `/brew-review`'s test runs, a check step's runs and a scratch tree's setup and test line all run at the priority they were started with.
- Gone with it: `scripts/below-normal-priority.ts`, the preload `scripts/lower-priority.ts`, the priority part of npm test's preload (`scripts/test-preloads.ts`), `npm run check`'s lowering, and the process runner's `belowNormal` option with its `nice -n 10` start and the Job Object helper's `BELOW_NORMAL_PRIORITY_CLASS`.

## Consequences
- A Brewery's test runs share the processor with its brewers on equal terms, and a red or green run takes about its tests' time under load.
- A person's test run on every core can slow the terminal and other sessions again; the scoped runs of ADR 0054 stay, and a person who wants a lower priority starts the run with one (`nice`, `start /belownormal`).
- `npm run test:integration` loads no preload, so it runs without Node's compile cache.
- Existing Brewery, by hand at the merge: its `foedrum.jsonc` `integration` line loads `--import ./scripts/lower-priority.ts`, which no longer exists; drop that argument.

## Alternatives considered
- **A flag in every check's environment (`FOEDRUM_CHECK`) that keeps a check at normal priority, and a person's runs below normal.** It keeps two behaviours of one command and a variable every repository's checks see, for a desktop gain the scoped runs already give.
- **Set `CI` in a check's environment.** It also makes the test budget fail a file over its budget (`scripts/test-budget-reporter.ts`), which on a loaded laptop measures the load.
- **Lower the brewers' sessions instead.** A brewer's session would then wait behind a person's own work on the same machine.
