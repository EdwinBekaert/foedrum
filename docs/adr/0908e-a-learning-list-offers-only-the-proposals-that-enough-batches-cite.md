# 0908e. A learning list offers only the proposals that enough batches cite

Date: 2026-12-08 · Status: Accepted · Extends [0908a](0908a-a-learning-batch-lists-proposed-rules-and-guidance-changes-a-person-accepts-by-number.md)

## Context
A learning list's proposals are written by a model, with the batches it says taught each one.
A proposal one batch cites is a guess, and a lesson a person already left out comes back under a new name.

## Decision
- `foedrum.jsonc` takes `lessonRepeats`, a whole number of 1 or more, read by serve as 2 when the file sets none.
- `checkProposals(proposals, facts, lessonRepeats)` keeps a proposal only when `lessonRepeats` distinct batches of the store cite it, counted through `proposeRule` ([0908b](0908b-a-lesson-is-proposed-at-a-threshold-its-caller-gives.md)); it returns the kept proposals in their order and the refused ones with a reason.
- A batch the store does not record counts for nothing, and several attempts of one batch count once.
- A proposal a person left out counts only the batches after the latest list that left it out, matched by its id or by a source (batch, step and attempt) it shares with the left-out one.
- A guidance change counts only the batches a sign of a wrong recipe is on.

## Consequences
- A model's ids and sources decide nothing a person sees until the store backs them.
- A renamed lesson does not return before new batches teach it again.

## Alternatives considered
- **A count in the cropper's prompt:** a model counting its own sources is the text the check exists to distrust.
