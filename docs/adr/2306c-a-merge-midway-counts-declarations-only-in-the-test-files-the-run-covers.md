# 2306c. A merge midway counts declarations only in the test files the run covers

Date: 2026-12-26 · Status: Accepted · Amends [2296b](2296b-what-a-merge-of-the-base-midway-added-to-the-tests-is-as-old-as-the-round-s-start.md) (with `testFiles`, what a merge added or removed is counted only in the test files the run names)

## Context

What a merge of the base inside a sent-back round added to a test file counts as declared at the round's start, for a test the report places at no line.
In a repository whose `checks` set `testFiles`, the run holds only the test files the step changed, yet the lines of every test file the merge brought were counted.
A round that added a test with the name of one the merge brought into another file was refused, though no report could name that other test.

## Decision

- **With `testFiles`, what a merge added or removed counts only in the test files the run names and in those the round changed**, whose tests it may have moved into a named one (`readAtStart` in `src/checks/mapped-proof.ts`).
- **Without `testFiles`, it counts in every test file**, since the test check runs the whole suite.

## Consequences

- A test a merge brought into a test file the step did not change no longer makes a namesake the round wrote an older test.
- A merge-brought test file that the round then edited is one the run names, so its older tests still count as declared.
- An existing Brewery need do nothing.
- Design: [the red proof](../design/checks/red-proof.md).

## Alternatives considered

- **Count the merge's lines in every test file:** it refuses a round that added a test.
