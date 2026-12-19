# 2025b. The Gauger keeps one test a behaviour, and the Taster of its tests flags a duplicate

Date: 2026-12-19 · Status: Accepted · Amends [0463](0463-a-taster-reads-the-gauger-s-tests-before-the-code-is-written.md) (what the `taste-tests` Taster looks for)

## Context
Two tests that pin one behaviour cost twice to run and to keep, and catch nothing the other does not.
Neither the Gauger's prompt nor the `diff/test-design` lens said anything about them.
Nobody after the Gauger may remove a test it committed red, so a duplicate can only go while the Gauger still holds the tests.

## Decision
- The Gauger writes one test a behaviour. When a test it writes makes a test the batch added a duplicate, it replaces that test in the same round. A test file from before the batch loses no test.
- The `diff/test-design` lens flags a duplicate only when the change is tests and throwing stubs alone, which is what the `taste-tests` Taster reads. On a change that holds the implementation it reports none.

## Consequences
- A duplicate the Taster flags goes back to the Gauger along the `taste-tests` route, before any code is written.
- A duplicate that survives to the final review stays.
- **Migration:** none for the defaults. A Brewery that keeps its own copy of the Gauger or of the lens adds the rules by hand, or goes without.

## Alternatives considered
- **Flag duplicates in every review:** the Cellarman, who takes those findings, may not remove a red test.
