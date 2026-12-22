# 2148c. The red step's test files leave out what a merge of the base brought in

Date: 2026-12-22 · Status: Accepted · Amends [2124b](2124b-a-gauger-round-is-read-without-what-a-merge-of-the-base-brought-in.md) (the red step's test files are read as the red proof reads them) and [0381](0381-a-brewer-that-writes-code-runs-the-quick-checks-before-its-end-and-is-sent-back-once.md) (which test files the checks before a brewer's end run)

## Context
The checks before a brewer's end run the red step's test files on a test line with `"files": true`.
After a Gauger round that started with a merge of main, every test file main had gained counted as the Gauger's.
The checks then ran tests that were not the step's, or no tests at all once the line passed its length limit.

## Decision
- `redTestFiles` reads the red step's rounds as the red proof does: once the ledger records a merge of the base before an attempt of that step, only the stretches between the merges on the first-parent line.
- Both use one function, `readStepOwn` in `src/checks/tests-guard.ts`.

## Consequences
- A test file that only a merge of the base changed is not among the red step's test files.
- A first-parent line git cannot read leaves no red step's test files, as a read git fails elsewhere there does; the check step is still the gate.
- By hand in an existing Brewery: nothing.
- Code: `readStepOwn` in `src/checks/tests-guard.ts`, `redTestFiles` in `src/checks/red-tests.ts` and `readOwn` in `src/checks/mapped-proof.ts`.
- Design: [how a brewer runs](../design/recipes/how-a-brewer-runs.md) and [the red proof](../design/checks/red-proof.md).
