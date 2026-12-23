# 0441. After a Taster's round the mutant step tests only the lines the round changed

Date: 2026-11-28 · Status: Accepted · Amends [0311](0311-brett-s-mutants-of-a-target-land-on-lines-the-change-added-in-a-code-area-of-the-test-map.md) (Brett is given the round's change, and a mutant lands on a line the round added), [0366](0366-deep-brew-builds-a-change-that-can-reach-a-lot-through-every-diff-lens-and-a-blocking-brett-step.md) (a Taster's round back runs Brett on the lines it changed, not on the whole change) and [0313](0313-the-engine-runs-brett-s-mutants-in-scratch-trees-against-a-fresh-baseline.md) (the engine runs a mutant only on a line the round changed, and a line it left keeps its verdict) · Amended by [0488](0488-after-a-merge-of-the-base-the-mutant-step-tests-the-whole-change-again.md), [1759](1759-brett-judges-a-confirming-run-against-one-unmutated-whole-check-runs-test-files-only-and-cuts-kept-verdicts.md), [2062c](2062c-a-kept-verdict-is-mapped-through-the-lines-a-round-moved-though-they-are-no-mutant-candidate.md), [2127](2127-a-batch-gets-one-mutants-send-back-and-nothing-in-its-round-sends-it-back-again.md) and [2148](2148-a-survivor-whose-verdict-a-later-run-dropped-is-not-filed.md)

## Context
In `deep-brew` the order is green, then the mutant step, then the Taster ([ADR 0366](0366-deep-brew-builds-a-change-that-can-reach-a-lot-through-every-diff-lens-and-a-blocking-brett-step.md)).
A Taster's finding sends the batch through Cellarman, the Finer and green, and then through the whole mutant step again: a new Brett session proposes mutants of the whole change, and every one runs again.
On #1161 two minor findings, a cast and a line of documentation, cost a second mutant round of about 12 minutes.
The order is on purpose: a surviving mutant sends the batch to the Gauger, and Cellarman writes the code again from the red proof's tip, so a Taster before Brett would have its fixes thrown away.
The maintainer decided the change on #1187 (2026-11-26).

## Decision
- **A Brett attempt after a Taster's round tests only the lines the round changed.**
  The round is the change from the commit the Brett attempt before it tested to its own.
  A Brett attempt has a round before it when the latest earlier attempt of its step succeeded and, between the two on the batch's path, a step other than Brett's own sent the batch back for findings after a review: a Taster's round.
  A first attempt, one after the Gauger's round (a survivor sent the batch back, a route from Brett's own step), and one after an attempt that recorded mutants and judged none of them (every one invalid or not judged, so no line of it was tested) test the whole change, as before.
- **Brett is given the round's change.** Its `change` input holds the commits and the diff since the commit the Brett attempt before it tested, so it proposes mutants only of the lines the round changed or added.
  The engine checks each mutant against the round's added lines ([ADR 0311](0311-brett-s-mutants-of-a-target-land-on-lines-the-change-added-in-a-code-area-of-the-test-map.md)): a mutant of a line the round left is invalid and never runs.
- **A line the round left keeps its verdict.**
  A killed, survived or timed-out mutant of the round before is matched by its file and the text of its line (leading and trailing blanks ignored), not its number: the lines the round did not add are the old lines it left, matched in order by their text, so a line the round deleted never takes the place of an identical line elsewhere in the file.
  A verdict whose line the round deleted, changed or moved is dropped, and so is one of a file the round deleted or moved; a mutant Brett proposes on a changed line is judged and records its own verdict.
  A verdict that did not judge its mutant (invalid, not judged) is not kept.
  The attempt records the kept verdicts beside its own, on the line each is on now, and a kept survivor still blocks a blocking step.
- **A round that changed no line of code** (only tests or docs, say) has no valid mutant: no baseline and no mutant runs, and the step passes at once with the kept verdicts.
  The attempt's own summary then says so: `the round changed no line of code: nothing was tested, and the kept verdicts stand`, which the pull request's step report shows.
- **A kept verdict shows as kept, with the round that decided it,** wherever the step's verdicts are shown: a record has `keptFrom`, the attempt number of the Brett attempt that decided the verdict, kept unchanged through the rounds that keep it and absent on a verdict the attempt decided itself.
  A survivor reads `(kept from round 1)` after its text, the counts read `(2 kept from round 1)`, and `foedrum replay` says `kept from round 1` after the verdict.
- **An attempt records at most `MOST_RECORDED_MUTANTS` mutants** (100, twenty rounds of Brett's five), since it holds the kept verdicts of the rounds before it.

## Consequences
- A Taster's round with two minor findings costs a short Brett session and the mutants of the lines it changed, not the baseline and every mutant of the whole change.
- A verdict of an unchanged line is as old as the round that decided it: a later change to a test or to code the line calls does not judge it again. A survivor the Taster's round could have killed by a new test stays a survivor until a Gauger's round.
- A merge of the base since the round before, or a rewind, makes the round's range more than the round's own; the range is read as it is, so Brett may be asked about lines the base brought in.
- A file read that fails for a file the round changed records the proposed mutants not judged and keeps no verdict of the round before.

### Migration
None before the first publish (M7): `keptFrom` is part of the record, with no reading of data written before it.
`step.finished`'s `mutants` list holds up to 100 records instead of 5.

## Alternatives considered
- **Run the whole mutant step again, as before.** It costs about 12 minutes for a cast and a line of documentation (#1161).
- **Put the Taster before Brett.** A survivor round writes the code again from the red proof's tip, which would throw away the Taster's fixes ([ADR 0366](0366-deep-brew-builds-a-change-that-can-reach-a-lot-through-every-diff-lens-and-a-blocking-brett-step.md)).
- **Match a kept verdict by its line number.** A round that adds a line above moves every number below it; the text is what stays ([ADR 0311](0311-brett-s-mutants-of-a-target-land-on-lines-the-change-added-in-a-code-area-of-the-test-map.md) finds a mutant's line by its text, too).
