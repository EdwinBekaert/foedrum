# 0488. After a merge of the base the mutant step tests the whole change again

Date: 2026-11-30 · Status: Accepted · Amends [0441](0441-after-a-taster-s-round-the-mutant-step-tests-only-the-lines-the-round-changed.md) (a base merged in since the round before makes the attempt a first one; a kept verdict is mapped through the round's hunks by line number; a round that only deleted code says so) · Amended by [2062c](2062c-a-kept-verdict-is-mapped-through-the-lines-a-round-moved-though-they-are-no-mutant-candidate.md)

## Context
[ADR 0441](0441-after-a-taster-s-round-the-mutant-step-tests-only-the-lines-the-round-changed.md) gives a Brett attempt after a Taster's round the change since the commit the Brett attempt before it tested.
Green merges the base on every pass when main moved ([ADR 0164](0164-a-batch-merges-its-base-before-its-last-check.md)), so on a busy day the range holds the lines the base brought in.
Brett may then mutate main's code, and a survivor there blocks a blocking step and sends the batch back to the Gauger for code that is not the batch's.
0441 recorded the risk in its Consequences.
A Taster's later round already avoids it: it reads no round range when the base was merged since the round, and reviews the whole change.
Two minor findings of the review of #1260 (#1270) are in the same code: a verdict on a line the round deleted could be kept on an identical line the round left, and a round that only deleted code was told it changed no line of code.

## Decision
- **A Brett attempt after a Taster's round tests the whole change when the base was merged since the commit the Brett attempt before it tested.**
  The check is the Taster's ([ADR 0190](0190-a-later-tasting-round-reviews-the-change-since-the-round-before.md)): the base the batch merged on the line to the attempt's head is not an ancestor of the commit the attempt before tested.
  The attempt is then a first one: its `change` input starts at the base it merged, the engine checks each mutant against the batch's own added lines, and it keeps no verdict of the round before.
  A base merged before that commit, or a merge on no line to the head, leaves the round as 0441 has it.
  The prompt and the engine ask the same question, with `mutantRoundSinceMerge`, so Brett is never told one range and checked against another.
- **A kept verdict is mapped through the round's hunks by line number.**
  The lines the round removed, by their numbers before the change, are no old line a kept verdict can be matched to: of `A, X, X, B` with the first `X` deleted, the verdict of the first `X` is dropped and that of the second is kept, on line 2.
  The lines are matched by their text as 0441 has it among those the round left.
- **A round that only deleted code says so.**
  Its summary reads `the round deleted lines of code and added none: nothing was tested, and the kept verdicts stand`, and for each verdict it dropped, `, but the verdict of <file>:<line> is dropped`.
  A round with only tests or docs keeps 0441's summary.

## Consequences
- A batch whose base moved between two Brett attempts tests its whole change again, as a first attempt does: the cost 0441 saved comes back on a busy day, and no survivor of main's code reaches the Gauger.
- A rewind (the commit the attempt before tested is not on the line to HEAD) still reads its range as it is; this record leaves it to 0441.
- `parseDiff` and `readDiff` give the line of each removed line (`removedAt`) when asked; no other reader asks.

### Migration
None before the first publish (M7).

## Alternatives considered
- **Subtract the lines the base brought in from the round's range.** It needs a second diff of the merge to tell the batch's lines from main's, where the whole change from the base the batch merged is one range a first attempt already reads.
- **Match a kept verdict by text alone, as 0441 did.** A deleted line then takes the place of an identical one left elsewhere.
