# 0528. A Gauger round that only updates tests is proven by passing whoever sent it, and the tests guard hands over to the Gauger

Date: 2026-12-04 · Status: Accepted · Amends [0474](0474-a-gauger-round-the-cellarman-sent-back-that-only-updates-older-tests-is-proven-by-passing.md) (any findings route, and files the batch added, count), [0358](0358-an-older-test-changes-only-in-the-gauger-s-red-commit.md) (a refused attempt goes to the Gauger once, instead of being tried again), [0354](0354-every-finding-of-a-taster-goes-back-along-one-on-findings-route.md) (a lone Taster's findings on the Gauger's tests go to the Gauger, as a round of the Taster's route) and [0128](0128-an-attempt-a-route-schedules-gets-what-sent-it-back.md) (the failed route of a refused attempt carries its out doc)

## Context
Only the Gauger may change a test the red step wrote or an older test ([ADR 0358](0358-an-older-test-changes-only-in-the-gauger-s-red-commit.md)), but three cases stopped the batch for a person to rewind it (Brewery #84, #88, #94 and others on 2026-12-03):
- a Taster's findings ask for a change in a Gauger test: the route goes to the Cellarman, whose edit the guard refuses until the batch is Stuck;
- the batch's own test file needs an update: the base does not hold it, so ADR 0474's passing proof did not apply and the round, with nothing new to fail, was refused;
- a round a Taster's or a mutant step's findings sent to the Gauger was proven red, though it only updated tests.

## Decision
- **Proven by passing, wider.** The rule of [ADR 0474](0474-a-gauger-round-the-cellarman-sent-back-that-only-updates-older-tests-is-proven-by-passing.md) holds for a round a findings route of any step sent back, and for a round the failed route of a step with the `testsUnchanged` guard sent back (the hand-over below). Its files are the ones the base holds and every file the proven step added in any round, read from the step's whole change (an edit names an older path, so it is no addition). All other conditions stay: only test-area files, no test added, no line the first round added removed, no skip in an added line, no failing test asked for. A round the red proof's or a mutant step's failed route sent back is proven red.
- **A finding on a Gauger test goes to the Gauger.** A runner marks the end of a step blocked on findings with the numbers of the findings whose file and line the guard keeps: a line of a test file the base holds, or a line the red step added, moved up by the lines a later step removed before it (`ofGauger`, kept in `step.finished` as `findings.ofGauger`). A lone step whose findings route goes to another step than the proven one sends the batch to the proven step along its own findings route while the route has a round left; the route counts that round as one of its rounds. The Gauger's route input names its findings and says the rest wait for the Cellarman. A Taster in a parallel group keeps to its group's route, which settles its children's findings together; this change does not split a group's round.
- **The guard hands over instead of stopping.** An attempt that fails with a reason starting `the guard testsUnchanged: ` goes, once in each pass, to the proven step along a failed route from the refused step, instead of trying again; the route input carries the reason and the refused attempt's out doc, which says which tests it wanted changed. A second refusal in the same pass takes the step's attempts as before and ends the batch.

## Consequences
- The three cases no longer need a person; a round that adds a test, or removes a line the first round added, is still proven red.
- `step.finished`'s findings may hold `ofGauger`; `Ending` of a blocked attempt may hold `ofGauger`.
- A kept line is moved by removals only: lines added before it by a later step are not counted, so a finding may miss a kept line, and then goes to the Cellarman, where the guard's one hand-over is the net.
- The kept tests are read at the batch's start, not at a merged base.

## Alternatives considered
- **Split every route by file.** A group's round would need its own split; left for later.
- **Let the Cellarman edit the test.** It is what the guard of ADR 0358 refuses.
