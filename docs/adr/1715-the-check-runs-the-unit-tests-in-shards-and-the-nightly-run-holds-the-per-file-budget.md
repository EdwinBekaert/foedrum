# 1715. The check runs the unit tests in shards, and the nightly run holds the per-file budget

Date: 2026-12-20 · Status: Accepted · Amends [0036](0036-test-budget-in-cpu-time.md) (a unit file's budget is checked in the nightly run), [0038](0038-npm-test-processes-refuse-process-starts.md) (a shard refuses process starts too), [0136](0136-the-test-budget-fails-only-in-ci.md) (for a unit file, only the nightly run of CI fails), [0242](0242-a-repository-can-name-a-fast-local-test-and-its-pull-request-checks-are-the-full-gate.md) (the `lcov.info` a `--base` run writes is the merged report) and [0241](0241-each-test-runs-at-the-stage-where-it-pays-the-check-runs-the-test-files-a-change-reaches.md) (how the check runs test files, and `--all` is no longer `npm test`)

## Context
`npm test` runs every unit, property and chaos file in a node process of its own, and `npm run check -- --all`, CI's test step, ran exactly that.
On CI, over the last 10 green runs on `main`, the `npm run check` step took a median of about 325 s on Linux, 455 s on Windows and 385 s on macOS; whole runs took about 620 s.

Measured on 2026-12-19 at commit `112651ef9` with node 24.24.0, 16 cores, a load of 30 to 87 and all 24,432 unit tests:

| Variant | Wall | CPU | CPU time | Failures |
|---|---|---|---|---|
| A process per file, no coverage | 107 s | 497% | 532 s | 0 |
| A process per file, coverage | 119 s | 788% | 939 s | 0 |
| One process | 69–72 s | about 100% | about 70 s | 0 |
| One process, coverage | 97 s | 95% | 92 s | 0 |
| 4 shards | 15 s | about 375% | about 57 s | 0 |
| 4 shards, coverage | 34 s | 289% | 98 s | 0 |
| A process per file, pinned to 4 cores | 203 s | 256% | 521 s | 0 |
| 4 shards, pinned to 4 cores (8 runs) | about 20 s | 285% | 57 s | 2 flaky runs |

The only failure was a timing race that fails a process per file too under the same load (#2040).
No test broke from a shared environment, working directory, timers or mocks.

## Decision
- **`npm run check` runs the unit files in shards**, side by side, with `--all` and for the files a change reaches alike: 4 by default, `--shards <n>` otherwise.
  Each shard is one node process with `--experimental-test-isolation=none` and `npm test`'s preload and reporters.
  The files are split the same way on every run: node's `--test-shard` over every unit file, and the reached files dealt out in sorted order.
- **The property and chaos files stay a process per file**, under their 15 s ceiling, beside the shards: they are few and costly, so sharding them gains little.
- **The coverage is merged.**
  Each test run writes LCOV to a report of its own and checks no threshold, since one shard alone covers only 82 to 89%.
  Once every test run has ended, `scripts/merge-coverage.ts` merges the reports and, with `--all`, holds the merged one to `npm test`'s thresholds; with `--base` it writes it to `lcov.info`.
- **The budget of a unit file moves to CI's nightly run**, which runs every unit file in a process of its own with the budget reporter, on every leg.
  It also catches a file that only passes beside others.
  A pull request run and a push run no longer check it.
- **A shard refuses process starts** as a test process does, and fails its own run.
- **`npm test` is unchanged**: a process per file, its coverage and its budgets.

## Consequences
- The unit tests take a fraction of the time they took in the check.
  The CI times of the new step are on the pull request that made this change.
- A unit file that grows costly reaches `main` and fails the next nightly run, where before its pull request failed.
- A file can pass or fail by what another file in its shard left behind.
  `npm test` runs it alone.
- The merged branch coverage is close to node's, not equal to it.
  node's LCOV gives a branch no column and leaves out one that ran as often as the code around it, so the merge matches the branches of a line by their order and counts a branch a report does not list as taken when that run ran the line.
  Different branches of one line that two runs each leave out cannot be told apart.
- The coverage thresholds are now written in `scripts/check.ts` too, which a unit test holds to `package.json`'s `test` script.
- A Brewery need change nothing: its `testChanged` line and its check lines run as before.

## Alternatives considered
- **One process for all unit files:** 69 to 97 s, slower than 4 shards, and the other cores stay idle.
- **Measure on CI first:** the numbers above settle the choice, and the pull request shows the CI times.
- **Leave it:** CI's check step stays at 325 to 455 s.
- **Merge test files into fewer, larger ones:** small files keep merge conflicts on test files rare when parallel batches change tests (#1252).
- **Merge the raw V8 coverage in place of LCOV:** node has no public call that merges it into its own report.
