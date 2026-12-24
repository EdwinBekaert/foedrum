# 2061. The cropper proposes a do-not-apply-when for a rule argued as not applying in more than one batch

Date: 2026-12-20 · Status: Accepted · Amends [1725](1725-a-house-yeast-rule-says-why-it-exists-and-when-it-does-not-apply.md) (a rule's `doNotApplyWhen` is no longer only written by hand: the cropper may propose one, and a person accepts it by number), [1189](1189-the-learning-list-proposes-curating-the-house-yeast-merging-combining-and-retiring-rules.md) (the list may also propose an exception) and [0908d](0908d-the-learnings-input-gives-the-proposing-brewer-every-batch-s-handovers-receipts-and-signs.md) (the `learnings` input gains the dismissed-finding line) · Amended by [2089](2089-a-commit-that-credits-claude-fails-the-attempt-and-the-readings-its-reviews-found-loose-are-tightened.md) and [2090](2090-an-existing-brewery-changes-nothing-for-a-later-guest-round-and-takes-the-cropper-s-new-text-for-exceptions.md)

## Context
Since [ADR 1725](1725-a-house-yeast-rule-says-why-it-exists-and-when-it-does-not-apply.md) a rule may carry a `doNotApplyWhen`, which a person wrote by hand in the rule's file.
The learning list could propose a `merge`, a `combine` or a `retire`, and no exception.
It could not see the evidence for one either: its `learnings` input held no line for a finding the Cellarman dismissed.
On 20 December the Brewery's records held 1,439 Taster findings that cite a rule, 61 of them dismissed, and only 6 distinct dismissed findings argued that the rule did not apply here.
A rule whose findings keep being dismissed that way is the one an exception is for.

## Decision
- The `learnings` input has a line for each finding an attempt dismissed whose `why` names the id of a rule the base holds, as a whole word: the batch, the step and attempt, the rule's id and the `why` on one line. A finding that was fixed, pre-existing or not this change's has none.
- A new proposal, `exception`, gives one existing rule a `doNotApplyWhen`. It names the layer in `repo`, the rule in `rule`, the sentence in `text`, the case it came from in `case`, and cites the attempts behind it in `sources`.
- The cropper proposes one only when the same rule was argued as not applying in more than one batch, never for a single dismissal. The list holds it to that: it needs at least two distinct batches among its sources, even where the Brewery's `lessonRepeats` is 1.
- The list refuses an exception for a rule its layer does not list, and for a rule that already has a `doNotApplyWhen`.
- Accepting it writes `doNotApplyWhen` into the rule's file in the layer the rule lives in ([ADR 2060](2060-a-curation-names-the-layer-of-its-rules-and-the-cropper-reads-every-layer.md)), keeping every other field and the rule's text. It is left out and named when the rule's file is not at the base, cannot be read, or already has an exception, which an earlier proposal of the same answer may have written.

## Consequences
- An exception is a proposal that cites batches, as a rule does, and has no proof run: no earlier run can show it.
- A dismissal that names a rule in words other than its id is not seen. A `why` that quotes a rule's id for another reason is read as naming it.
- The dismissed lines add to the input and are cut by its budget, oldest first, as every other line is.
- No field is optional for data written before this change: nothing is published yet.

## Alternatives considered
- **A rule id in each disposition:** the Cellarman's out doc would need a new field that every dismissal fills in, and the lines already hold the id in the `why`.
- **Propose one for a single dismissal:** one batch's argument is not yet a pattern, as a lesson one batch taught is not yet a rule.
