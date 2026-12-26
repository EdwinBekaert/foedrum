# 2306c. A merge midway counts declarations only in the test files the run covers

Date: 2026-12-26 · Status: Accepted · Amends [2296b](2296b-what-a-merge-of-the-base-midway-added-to-the-tests-is-as-old-as-the-round-s-start.md) (with `testFiles`, what a merge added or removed is not counted in a test-named file that the run can neither name nor load and the round did not change)

## Context

What a merge of the base inside a sent-back round added to a test file counts as declared at the round's start, for a test the report places at no line.
In a repository whose `checks` set `testFiles`, the run holds only the test files the step changed, yet the lines of every test file the merge brought were counted.
A round that added a test with the name of one the merge brought into a file the run did not hold was refused, though no report could name that other test while it stayed there.
A file the run does not name can still run in it: a named file can inherit a test from a shared class it imports.

## Decision

- **With `testFiles`, what a merge added or removed counts in every test file but one whose name marks a test, that the run can neither name nor load and the round did not change** (`readAtStart` in `src/checks/mapped-proof.ts`).
- **A run can load a test-named file that a named file, or a code file of the test area whose name marks no test, mentions by its name without the extension**, as an import writes it, and so on from each file so found, as the files stand at the tip (`readLoadable` in `src/checks/step-commits.ts`).
- **Without `testFiles`, it counts in every test file**, since the test check runs the whole suite.

## Consequences

- A test a merge brought into a test-named file that nothing the run can load mentions no longer makes a namesake the round wrote an older test.
- A mention in a comment or a string counts as an import does, so such a file's older tests still count as declared, and a round that wrote a namesake of one can be refused.
- A test-named file that a run loads without any of these files mentioning it, such as through a folder's index file whose name marks a test or a list of files read at run time, is not found: a test inherited from it counts as added.
- A merge-brought test file that the round renamed or deleted still counts, so a test the round moved from it into a named file is no added one.
- A repository with `testFiles` has its test area's shared code files read, in a sent-back round that merged the base midway and has a test the report places at no line.
- An existing Brewery need do nothing.
- Design: [the red proof](../design/checks/red-proof.md).

## Alternatives considered

- **Count the merge's lines in every test file:** it refuses a round that added a test.
- **Count them only in the test files the run names and those the round changed:** a test added to a shared class that a named file inherits would count as added, and a round that wrote no test would be proven.
- **Count them also in the files `namedTestFiles` leaves out:** a shared class in a file it does not leave out, as `tests/base_cases.py` or `tests/test_base.py`, would still count as added.
