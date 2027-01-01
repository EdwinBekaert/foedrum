# 2422. Brett and the final Taster judge one tree, and one round answers both

Date: 2026-12-31 · Status: Accepted · Amends [0366](0366-deep-brew-builds-a-change-that-can-reach-a-lot-through-every-diff-lens-and-a-blocking-brett-step.md) (Brett runs beside the Taster, not before it, and the docs step before both), [0168](0168-a-parallel-group-runs-its-lens-steps-side-by-side.md) (a parallel group may hold one Brett step beside one Taster), [0354](0354-every-finding-of-a-taster-goes-back-along-one-on-findings-route.md) (such a group's route is the Taster's alone, and may wait for a survivor round), [0357](0357-after-a-round-back-a-group-runs-again-only-its-every-round-children-and-those-with-findings.md) (what runs again in such a group) and [2127](2127-a-batch-gets-one-mutants-send-back-and-nothing-in-its-round-sends-it-back-again.md) (the Taster's findings may follow inside the survivor round)

## Context

Deep-brew ran Brett, then the docs step, then the final Taster.
Brett's survivors sent the batch back through the build, the Finer and green before the Taster read a line.
The Taster's findings then sent it back along the same steps a second time.
Both judge the same code, and neither writes, so neither needs to wait for the other.

[ADR 0366](0366-deep-brew-builds-a-change-that-can-reach-a-lot-through-every-diff-lens-and-a-blocking-brett-step.md) kept Brett out of a group because a group held only Tasters, whose findings all go to one step.
Survivors go to the Gauger and a Taster's findings to the Cellarman, so one shared route does not fit them.

## Decision

A parallel group may hold one Brett step and one Taster's step, and nothing else.
Each keeps its own route and its own count of rounds.
This changes [ADR 0168](0168-a-parallel-group-runs-its-lens-steps-side-by-side.md)'s "a skip of a child skips its group" for Brett and the Taster: a skip of one skips nothing of the other.
Two Tasters beside Brett are refused: no recipe needs them, and their shared route would be a third to order.

Deep-brew's steps after green are the docs step, then the group `review` of `mutants` and `taste`, then the pull request.
The docs step comes first so the Taster still reads the docs with the code.

Once both ended, one round answers both.

- The Taster's findings that no round can answer make the batch Stuck before anything goes back.
- The survivors go to the Gauger first.
  His tests are added to the code as it is, so the code round after them breaks no work of his.
- The Taster's findings follow where the batch reaches the Cellarman, before green, along the Taster's own route and counted there.
- Findings that all name a doc send no code round: the docs step reads them as the batch comes to it.

A round for survivors alone usually adds only tests.
The docs step and the Taster then do not run again.
Both run again when any brewer but the Gauger committed, or when another route sent the batch back.
Both also run again when green merged a main that moved during the round, since that merge brings in code neither has read.
The final Taster runs again too when the Taster of the tests found something in the round.
So the final Taster does not read the tests such a round added.
The red proof and the Taster of the tests do, and the merge brief says which commit the final Taster read.

## Consequences

On past batches of 1,500 to 2,500 changed lines it saves about 6 minutes and 1.2M tokens each beyond [ADR 2421](2421-a-survivor-round-whose-tests-pass-on-the-code-passes-over-the-cellarman.md), an estimate from replaying the log.
Running the docs step and the Taster again after every survivor round would save about 5 minutes and 0.2M tokens.
Brett now judges the code before the Taster's fixes, so he runs again on the lines they changed, and survivors past the one send-back are noted as before.

A Brewery that uses the default Deep-brew changes nothing.
One with its own copy keeps its order until it takes the group over, and both orders load.
A batch at Deep-brew's old `mutants` step at the upgrade goes Stuck as that step ends, since its recipe gained a step beside it: a `foedrum rewind` to `docs` runs the docs step, which it had not reached, and then both.
A batch at any other step goes on in the new order.
