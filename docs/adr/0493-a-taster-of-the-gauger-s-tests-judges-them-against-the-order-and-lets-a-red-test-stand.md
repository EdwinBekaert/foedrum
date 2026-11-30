# 0493. A Taster of the Gauger's tests judges them against the order and lets a red test stand

Date: 2026-11-30 · Status: Accepted · Amends [0463](0463-a-taster-reads-the-gauger-s-tests-before-the-code-is-written.md) (what the `taste-tests` Taster judges a test by)

## Context
The `taste-tests` step runs a Taster through `diff/test-design` on the Gauger's tests alone, after the red proof and before any code is written (ADR 0463). The lens did not say what a failing new test means there, nor what a test's behaviour is judged against.
On 2026-11-30 the Foedrum Brewery's batch for #1214 showed both. The Gauger wrote tests that a deadline or hung-process stop keeps its out doc, as the order says, and the red proof passed. The `taste-tests` Taster found "Five new tests fail at HEAD: they pin an out-doc copy for a limit stop that the change does not build", judged against ADR 0457, which the batch itself wrote and which left that item out. The Gauger deleted the tests, the next red proof found no failing test, the Gauger ended blocked, and a person's rewind to `implement` was the way on.

## Decision
- The `diff/test-design` lens says that a new test that fails at HEAD before the code exists is the red step working, never a finding by itself. Only the reason it fails is judged, as before (a missing import, a stub that returns a value).
- The lens says that whether a test asks for the right behaviour is judged against the order, never against an ADR or design page the batch itself added. A page the batch wrote is the batch's own account of the change, not a standard the batch is held to.
- The rule sits in the lens, not in the Taster's prompt, because the final Taster of Deep-brew and the Gauger read the same lens and the same two facts hold for them. [Tasting](../design/recipes/tasting.md) says it where it describes `taste-tests`.

## Consequences
- A test that the order asks for is no longer sent back for failing before the code, or for disagreeing with a record the batch wrote.
- A test that is wrong against the order, or red for the wrong reason, is still a finding.
- **Migration:** none for the defaults. A Brewery that keeps its own copy of the lens replaces the default and adds the two sentences by hand, or goes without.

## Alternatives considered
- **Put the rule in `taster.md`:** it would reach every Taster, among them those that judge a change against the repository's rules, where a page the batch added may count.
- **A new input that lists the new tests and the red proof's result:** an engine change for what two sentences of the lens say.
