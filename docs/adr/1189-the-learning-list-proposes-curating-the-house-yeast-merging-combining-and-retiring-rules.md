# 1189. The learning list proposes curating the house yeast: merging, combining and retiring rules

Date: 2026-12-10 · Status: Accepted · Amends [0015](0015-house-yeast.md) (curation is the cropper's numbered list, not a periodic step whose changes arrive as pull requests), [0908a](0908a-a-learning-batch-lists-proposed-rules-and-guidance-changes-a-person-accepts-by-number.md) (a list holds rules and guidance changes: it now also holds curations of the rules), [0908d](0908d-the-learnings-input-gives-the-proposing-brewer-every-batch-s-handovers-receipts-and-signs.md) (the `learnings` input adds each attempt's house-yeast selection and the rules the base holds) and [0908e](0908e-a-learning-list-offers-only-the-proposals-that-enough-batches-cite.md) (a curation cites no batch, so it is held to no count until a person leaves it out) · Amended by [1725](1725-a-house-yeast-rule-says-why-it-exists-and-when-it-does-not-apply.md), [2060](2060-a-curation-names-the-layer-of-its-rules-and-the-cropper-reads-every-layer.md) and [2061](2061-the-cropper-proposes-a-do-not-apply-when-for-a-rule-argued-as-not-applying-in-more-than-one-batch.md)

## Context
[ADR 0015](0015-house-yeast.md) plans curation of the house yeast: merging duplicates, combining similar rules and retiring unused ones.
Nothing does it.
Each attempt records the rules it was given and those a budget cut on its `step.finished` (`HouseYeastSelection`), but no later prompt reads them.
Since [ADR 0437](0437-a-taster-can-report-a-house-yeast-rule-as-wrong-and-a-writer-s-rules-are-not-cut-for-a-budget.md) a writer gets every matching rule with no budget, so only a reviewer's attempt has a cut.
The learning list ([ADR 0908a](0908a-a-learning-batch-lists-proposed-rules-and-guidance-changes-a-person-accepts-by-number.md)) already reads every batch the store holds and asks a person to answer by numbers.

## Decision
- The fold keeps each finished attempt's `houseYeast`, and the `learnings` input writes one line for it, after its receipt and before its handover: `<batch> <step>#<attempt> house-yeast: selected <ids>; cut <ids>`, with `none` for an empty side.
  Every finished attempt that recorded a selection gets its line, whether or not an attempt of its step was given the same rules.
- The `learnings` input also lists each active rule of the Brewery layer, by id with its text, under `Rules the base already holds`: a rule no attempt was given has no `house-yeast` line, and a merge or a combine needs the text.
  The repository layers are not listed.
- A list holds three more kinds of proposal beside `rule` and `guidance`: `merge` (duplicate rules), `combine` (similar rules) and `retire` (a rule no attempt was given in the lines the cropper has, or that every reviewer it matched cut).
  A curation has `id`, `kind`, `text`, `scope` and `rules`, the ids of the rules it is about: at least 2 for a merge or a combine, at least 1 for a retire, at most 20.
  It has no `recipe` and no `sources`; its text names the numbers behind it.
- A curation is one numbered option of the same question, `<n>. <kind>: <text> (<scope>) rules: <ids>`, and a person accepts or leaves it out by number in the same answer.
  The question keeps its id in `lessons` with no sources, so a `Lesson` may hold none.
- A curation gets no proof run: a merge keeps the text, and a retirement shows its zero use.
- `checkProposals` keeps a curation that no answered list left out, with no count.
  A curation a person left out is matched by its id and, like a rule, counts only the batches the store gained after that answer, whether or not a sign is on them, until `lessonRepeats` of them came ([ADR 0908e](0908e-a-learning-list-offers-only-the-proposals-that-enough-batches-cite.md)).
- The cropper's prompt says how to read a `house-yeast` line and the three kinds, and states the `rules` cap.
- Nothing here applies a curation: an accepted one is a decision the learning list records, as an accepted rule is.

## Consequences
- A curation reaches a person at once, though no batch cites it, and the evidence it gives is the numbers in its text, which a person can check against the `house-yeast` lines; a model's count of them is not checked by the engine, nor is a rule id it names against the rules the base holds.
- A rejected curation comes back only after `lessonRepeats` batches, as any rejected proposal does, when it comes back under the id it had; the store keeps the id of a lesson and its sources, not the rules a curation names.
- `schemas/event.json` and `schemas/step-outcome.json` no longer require a stored lesson's `sources` to hold one.
- No field is optional for data written before this change: nothing is published yet.
- Existing Brewery: nothing by hand.

## Alternatives considered
- **A proof run for a curation:** a merge keeps the text and a retirement shows zero use, so a run would measure nothing.
- **A curation that cites its attempts as sources:** a retirement is for a rule no attempt was given, so it has no attempt to cite.
- **A separate list or step for curation:** a person would answer twice; the order asks for the same answer by numbers.
