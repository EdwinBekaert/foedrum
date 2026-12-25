# 2280. With test-first off, a mutant step's survivor round goes to the first step that ran

Date: 2026-12-25 · Status: Accepted · Amends [0064](0064-test-first-recipes-when-onblocked-and-a-red-proof-required.md) (a route back to a step skipped with test-first off leaves no batch Stuck when a mutant step's survivors take it), [0489](0489-brett-s-mutants-run-the-tests-brett-names-with-no-baseline-coverage-run.md) (a survivor run again with no test file to run is survived, not "not covered"), [0371](0371-a-sub-order-the-approved-plan-marks-test-first-off-brews-without-its-recipe-s-test-first-steps.md) (only the Cellarman's own route to the Gauger stays Stuck in such a batch) and [2127](2127-a-batch-gets-one-mutants-send-back-and-nothing-in-its-round-sends-it-back-again.md) (the one send-back may go to a step other than the Gauger, with no red proof in its round)

## Context

Deep-brew sends Brett's survivors to the Gauger, and a batch with test-first off skips the Gauger.
The first survivor left every such batch Stuck on a divergence that did not name it, with no round counted, so the way out at the cap was never reached.
A retry asked Brett for new mutants, so it could pass by not proposing the survivor again.

## Decision

When a mutant step's findings route goes to a step the batch skipped because test-first is off, the round goes to the first step after it that the batch ran and that comes before the mutant step: `implement` in Deep-brew.
With no such step the batch is Stuck as before.
The round keeps its route and counts against the route's `maxRounds`.
The brewer is told to add or strengthen a test that catches each survivor and to keep its code.

No red proof runs in that round, so the engine checks it.
The blocked attempt's event says the survivors went past (`survivorsSentPast`), and the step's next attempt runs each one's recorded edit again beside the mutants Brett proposes, on the line it is on by then.
An edit Brett proposes again runs once.
One with no test file to run survives.
One whose line's code is gone is not run, one a round dismissed as equivalent is recorded so, and one whose kept edit no longer applies is not judged.

A route to a skipped step from any other step stays Stuck.

## Consequences

A Brewery changes nothing.
A batch already Stuck on the skipped Gauger recorded no mark: a retry of its mutant step is judged as before, and its next survivor takes the new round.
A record keeps a survivor's edit squeezed and cut, so a line with runs of spaces or past the cut is not judged, and no follow-up lists it.
