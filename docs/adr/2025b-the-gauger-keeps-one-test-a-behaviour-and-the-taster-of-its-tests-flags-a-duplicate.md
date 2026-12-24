# 2025b. The Gauger keeps one test a behaviour, and the Taster of its tests flags a duplicate

Date: 2026-12-19 · Status: Accepted · Amends [0463](0463-a-taster-reads-the-gauger-s-tests-before-the-code-is-written.md) (what the `taste-tests` Taster looks for) · Amended by [2116b](2116b-the-gauger-removes-an-older-test-the-order-names-for-removal.md)

## Context
Two tests that pin one behaviour cost twice to run and to keep, and catch nothing the other does not.
Neither the Gauger's prompt nor the `diff/test-design` lens said anything about them.
The Cellarman may not remove a test committed red, so a duplicate can only go before the code is written.

## Decision
- The Gauger writes one test a behaviour. When a test it writes makes a test the batch added a duplicate, it replaces that test in the same round. No test from before the batch is removed. Its out doc names each test it removed or changed this way, and why.
- The `diff/test-design` lens flags a duplicate only when the change is tests and throwing stubs alone, apart from a dependency moved to the release the order waits for, which is what a `taste-tests` Taster reads. On a change that holds the implementation it reports none.

## Consequences
- A duplicate the Taster flags goes back along the `taste-tests` route before any code is written: to the Gauger in Deep-brew and Pint, and to the Microbiologist in Infection Check, whose prompt says only how to answer such a finding.
- A duplicate that survives to the final review stays.
- **Migration:** none for the defaults. A Brewery that keeps its own copy of the Gauger, the Microbiologist or the lens adds the rules by hand, or goes without.

## Alternatives considered
- **Flag duplicates in every review:** the Cellarman, who takes those findings, may not remove a red test.
