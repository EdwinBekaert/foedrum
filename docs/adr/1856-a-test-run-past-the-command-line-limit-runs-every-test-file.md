# 1856. A test run past the command-line limit runs every test file

Date: 2026-12-14 · Status: Accepted · Amends [0241](0241-each-test-runs-at-the-stage-where-it-pays-the-check-runs-the-test-files-a-change-reaches.md) (`npm run check` runs every test file when the files a change reaches do not fit a command line) and [0540](0540-green-runs-the-tests-closest-to-the-change-and-the-pull-request-s-ci-stays-the-full-gate.md) (so does `node scripts/test-changed.ts`).

## Context
`npm run check` starts node with every test file the change reaches on its command line (`scripts/check.ts`), and `node scripts/test-changed.ts`, a Brewery's `testChanged` line for Foedrum's own repository, does the same with the files closest to the change (`scripts/test-changed/core.ts`).
A Windows command line holds at most 32,767 characters.
A change that reaches about 900 test files passes that, and node fails with `spawn ENAMETOOLONG` before a test runs: #1842's change reached 902 files and #1850's 905, both on 14 December.
A hand session then ran a subset it picked, and a Brewery check step on Windows would fail its batch's check with no test result.

## Decision
- **One limit, 30,000 characters, on node's arguments joined by spaces** (`fitsCommandLine` in `scripts/check.ts`). It leaves room under 32,767 for node's own path and the quotes Windows adds to an argument with a space.
- **It holds on every platform.** A run on Linux or macOS takes the same path as one on Windows, so a change behaves alike on a developer's machine, in CI and in a Brewery.
- **Past it, every test file runs** through the glob node expands itself (`TEST_GLOB`), as a change that reaches them all already does (`withinCommandLine`). Past about 900 of the suite's files, the whole suite costs little more than the files reached.
- **The run says why.** `npm run check` writes `Every test file runs, without coverage: the <n> test files the change reaches make a command line longer than 30000 characters`, or `with its coverage in lcov.info` in place of `without coverage` when `--base` asks for coverage. `node scripts/test-changed.ts` writes `Every test file runs: <why>.` before the run, and does the same for any other reason every test file runs.
- `npm run check` and `scripts/test-changed/core.ts` take the limit from one function, so the two cannot drift.

## Consequences
- A change that reaches more than about 900 test files runs the whole suite, which takes longer but starts. A Brewery check step gets a real result within its deadline. A hand session's `npm run check` keeps its 300 s step deadline, and on a laptop running several sessions the whole suite takes longer than that, so the step times out: such a session runs the files it changed, each alone, as `.claude/rules/hand-sessions.md` says for a change that reaches every test file, and CI runs every test file on every pull request.
- A Brewery check step that failed with `spawn ENAMETOOLONG` now runs the whole suite. Nothing stored changes.
- The limit is measured on node's arguments, not on the whole command line the operating system builds; the margin covers the difference.

## Existing Brewery
Nothing by hand. A batch's check step runs `scripts/test-changed.ts` from its own worktree, so a batch gets the change once its base holds it, through a merge of main.

## Alternatives considered
- **Split the files into several node runs.** Each run would need its own TAP and LCOV report, joined after, and a check step reads one of each; the reports of the runs would also have to agree on what a failure in one means for the others. The whole suite gives the same result with one run.
- **A list of files in a file.** node's test runner takes its files as arguments and globs, and reads no list from a file.
- **Apply the limit on Windows only.** A run would then pass on Linux and fail on Windows for the same change, and CI's Windows leg would be the first to see it.
