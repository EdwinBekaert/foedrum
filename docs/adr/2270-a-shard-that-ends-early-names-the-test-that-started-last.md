# 2270. A shard that ends early names the test that started last

Date: 2026-12-25 · Status: Accepted · Amends [1715](1715-the-check-runs-the-unit-tests-in-shards-and-the-nightly-run-holds-the-per-file-budget.md) (what a shard says when its process ends before it is done)

## Context

A shard is one process for many test files, and node's reporters run in it.
When a test, or code a test left running, ends that process, every later file is lost and nothing says which test it was.
On 25 December 2026 a check failed that way: its only line was `node --test (every test file in test/unit/, shard 4/4, with coverage)`.
With a process per file the runner reports the file, so nothing was needed there.

The end came from the tasting comparison's harness, which called `process.exit` when a run could not run.
Its test replaced `process.exit` while a test ran, but the run's failure first ended the test as an unhandled rejection, which put the real one back.

## Decision

- **The shard's preload remembers the test that started last**, through a `beforeEach` hook that runs before every test of every file.
- **When the process exits while something is left to run, it writes the exit code, the file and the test**, or that no test had started, to standard error, and fails the run.
  An exit with code 0 would otherwise pass a shard that skipped the rest of its files.
- **The shard is done at node's `beforeExit`**, which `process.exit` skips, not at the end of the last test.
  node sets a failed test's exit code only once nothing is left to run, so a `process.exit(0)` in code a test left running would pass a shard with a failed test.
- Failing the run improves an owner that is already there, the check that CI runs, in the row "Bad code reaching `main`" of [who guards what](../trust-boundaries.md).
  The local check collects no coverage, so no later step of it would notice a shard that skipped files.
- It names the test that started last, not one that is certainly at fault: code left running by an earlier test can end the process too.
- Only a shard does this.
- The harness no longer ends the process: `compare` rejects with the reason, and the scripts that await it end with it.

## Consequences

- A failed check whose shard died names a file and a test to start from.
- A shard killed from outside, at its step's deadline or for its output, still says only that: no exit listener runs then, and the check names the reason itself.
- A Brewery need change nothing.

## Alternatives considered

- **Make `process.exit` throw in every test process:** the code under test may catch the throw, tests that replace it themselves would meet two stand-ins, and it does not cover an uncaught error.
- **Read node's `test:start` events in a reporter:** the reporter's stream lags behind the tests, so at the exit it may hold an older test.
