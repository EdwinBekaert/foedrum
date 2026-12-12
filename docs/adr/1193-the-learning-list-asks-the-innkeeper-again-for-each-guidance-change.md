# 1193. The learning list asks the Innkeeper again for each guidance change

Date: 2026-12-12 · Status: Accepted · Amends [1192e](1192e-a-prove-step-proves-each-kept-rule-before-the-list-is-asked.md) (a guidance change is proved too), [1192g](1192g-a-proposed-rule-reaches-a-proof-attempt-s-prompt-before-a-person-accepts-it.md) (a prove attempt also rebuilds the repositories input) and [1192h](1192h-the-learning-list-marks-each-rule-by-its-proof-run.md) (a guidance change has a mark)

## Context
The learning list proposes guidance changes from two signs: a person switched a batch's recipe from the one the Innkeeper suggested, or a batch went Stuck with its review rounds used up. The person who accepts one reads only the evidence of its sources, never whether the Innkeeper would now choose differently. The proof run of a past step ([1192e](1192e-a-prove-step-proves-each-kept-rule-before-the-list-is-asked.md)) runs a past attempt again with one change, which is what a guidance change needs.

## Decision
- **A guidance change is proved** by a prove attempt of the same prove step as a rule's, when it cites an attempt of the Innkeeper (a step the recipe says chooses the recipe) or a later attempt of a batch that had one. Its source is that Innkeeper attempt, which must have finished, committed, recorded what it read and be no prove attempt; for each batch it cites in order, the first that has one is proved, and the next if that proof ran nothing. A change that cites no such batch gets no proof.
- **The one change is in the `recipes` input.** The prove attempt makes the order, the repositories and the recipes again as the Innkeeper's attempt read them, with the proposal's text as the line `field` of the recipe it names and the Brewery's guidance everywhere else. It is no house-yeast rule. A recipe the Innkeeper is not offered, or a text that is no line of a recipe's guidance (one line, at most 300 characters), fails the plan, so a proof never runs the live guidance by mistake.
- **The Innkeeper's question ends the proof**, not the batch. It ends every attempt with a question, so the prove attempt of a guidance change that ends with one is ended like any other, and the list is asked once every proof of it ended.
- **The option ends in what the Innkeeper suggests now**, the recommendation of its question, as model text: on one line, cut at 160 characters and kept free of secrets. `proof: now suggests <recipe>, the recipe the person switched to` for a batch a person switched, `…, not <switched to>, the recipe the person switched to` when it suggests another; `proof: now suggests <recipe>, same as before` or `…, was <recipe>` for a batch that went Stuck with its review rounds used up, against what its Innkeeper attempt suggested. The inputs that changed since follow as a rule's do, but for `recipes`, which the proof changed itself.
- **`proof: no Innkeeper attempt to compare`** for a change none of whose sources has such an attempt; a proof that ran nothing is quoted as a rule's is.

## Consequences
- A rebuild of an attempt's inputs now makes the `repositories` input too, so a prove attempt may run an attempt of a brewer that reads it.
- The prove attempt of a rule that ends with a question still sticks the batch for a person's answer, as before.
- An existing Brewery need change nothing: no key, event or field is added.

## Alternatives considered
- **Keep the change in the proof's own field of `proof.chosen`.** The lesson of the list already holds the recipe, line and text, so a second copy could differ from it.
- **Mark only the batches that went Stuck.** A person who switched a recipe is the clearest sign of a guidance that misled the Innkeeper.
