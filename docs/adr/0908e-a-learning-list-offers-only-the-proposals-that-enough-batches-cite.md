# 0908e. A learning list offers only the proposals that enough batches cite

Date: 2026-12-08 · Status: Accepted · Amends [0908a](0908a-a-learning-batch-lists-proposed-rules-and-guidance-changes-a-person-accepts-by-number.md) (its out doc is read as `needs_input` with a question of every proposal: it is now a question of the proposals the check keeps, or `done` when it keeps none) · Amended by [1189](1189-the-learning-list-proposes-curating-the-house-yeast-merging-combining-and-retiring-rules.md), [1190a](1190a-a-learning-list-proposal-names-the-repository-scope-and-field-it-is-written-to.md), [1192e](1192e-a-prove-step-proves-each-kept-rule-before-the-list-is-asked.md) and [2089b](2089b-a-learning-list-counts-the-batches-that-cite-a-proposal-with-its-own-counter.md)

## Context
A learning list's proposals are written by a model, with the batches it says taught each one.
A proposal one batch cites is a guess, and a lesson a person already left out comes back under a new name.

## Decision
- `foedrum.jsonc` takes `lessonRepeats`, a whole number of 1 or more, read by serve as 2 when the file sets none.
- `checkProposals(proposals, facts, lessonRepeats)` keeps a proposal only when `lessonRepeats` distinct batches of the store cite it, counted through `proposeRule` ([0908b](0908b-a-lesson-is-proposed-at-a-threshold-its-caller-gives.md)); it returns the kept proposals in their order and the refused ones with a reason.
- A source counts only when the store records that attempt of that step in its batch, so a batch the store lacks, or a step or attempt that never ran, counts for nothing and never matches a lesson a person left out; several attempts of one batch count once.
- A proposal cites at most 50 sources, which the store keeps in the question's `lessons`.
- A proposal a person left out counts only the batches the store gained after the answer of the latest list that left it out, matched by its id or by a source (batch, step and attempt) it shares with the left-out one; the fold keeps with an answered list how many batches the store held at its answer. A batch the left-out lesson cited never counts again, though it came after that list's own batch.
- A guidance change counts only the batches a sign of a wrong recipe is on.

- The check runs when the step's out doc is read, from the facts of the folded store: `lessonRepeats` reaches the attempt plans, which build the out doc schema with the check.
- The list offers the proposals the check keeps, and the last line of its question's `whyBlocking` says how many were left out and why; when it keeps none the step ends `done` with that line as its summary.
- A question keeps `lessons`, the id and sources of each offered proposal in the order of its options, and the fold keeps them with the answered list, so a later list finds a lesson a person left out by id or by source.

## Consequences
- A model's ids and sources decide nothing a person sees until the store backs them.
- A renamed lesson does not return before new batches teach it again.
- `schemas/foedrum.json` gains `lessonRepeats`, and `schemas/event.json`, `schemas/step-outcome.json`, `schemas/out-doc.json` and `schemas/mutants.json` gain a question's optional `lessons`.
- An older Foedrum cannot read a question that has `lessons`.

## Existing Brewery
Nothing by hand is needed, but the default changes what a list offers: with no `lessonRepeats` in `foedrum.jsonc`, every serve leaves out the proposals one batch cites, and a list whose proposals all are left out ends `done` with no question.
A Brewery that wants every proposal offered sets `"lessonRepeats": 1`.

## Alternatives considered
- **A count in the cropper's prompt:** a model counting its own sources is the text the check exists to distrust.
