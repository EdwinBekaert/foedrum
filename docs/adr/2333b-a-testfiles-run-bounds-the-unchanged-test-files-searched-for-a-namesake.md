# 2333b. A `testFiles` run bounds the unchanged test files searched for a namesake

Date: 2026-12-27 · Status: Accepted · Amends [2277b](2277b-a-test-no-added-line-declares-is-looked-for-in-the-test-files-nothing-changed.md) (with `testFiles`, not every other test file is searched) and [2306c](2306c-a-merge-midway-counts-declarations-only-in-the-test-files-the-run-covers.md) (what the run can load is also read in a round that merged no base)

## Context

A test a sent-back round seems to add, placed at no line and declared by no added line, is looked for in the test files nothing changed.
Every one of them was read, also with `testFiles`, where the run holds only the test files the step changed and what they load.
A namesake in a file the run never executes made the round's new test an older one, though no report could name that other test.

## Decision

- **With `testFiles`, a test file nothing changed is searched only when the run can load it** (`roundTests` in `src/checks/mapped-proof.ts`).
  What a run can load is as ADR 2306c tells it (`readLoadable` in `src/checks/step-commits.ts`), with the merge's lines or without a merge.
- **It is read only when there is a test to search for.**
- **Without `testFiles`, every one is searched**, since the test check runs the whole suite.

## Consequences

- A round that adds a test with the name of one in a file the run skips is no longer refused for it.
- A test-named file that a run loads with no named or shared file mentioning it is not found, as in ADR 2306c, so a test it declares counts as added.
- A repository with `testFiles` has its test area's shared code files read in a sent-back round that has such a test, and one that cannot be read blocks the red proof on its environment.
- An existing Brewery need do nothing.
- Design: [the red proof](../design/checks/red-proof.md).

## Alternatives considered

- **Keep searching every test file:** it refuses a round that added a test.
- **Search only the files the run names:** an older test that a named file inherits from a shared class would count as added, and a round that wrote no test would be proven.
