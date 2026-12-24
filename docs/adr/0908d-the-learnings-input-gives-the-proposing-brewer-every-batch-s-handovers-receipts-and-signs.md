# 0908d. The learnings input gives the proposing brewer every batch's handovers, receipts and signs

Date: 2026-12-08 · Status: Accepted · Amends [0340](0340-a-brewer-s-handover-is-kept-as-a-proposal-and-reaches-no-later-prompt.md) (a handover reaches the prompt of a brewer that asks for `learnings`) and [0908a](0908a-a-learning-batch-lists-proposed-rules-and-guidance-changes-a-person-accepts-by-number.md) (the fold keeps the accepted numbers of an answered list) · Amended by [1189](1189-the-learning-list-proposes-curating-the-house-yeast-merging-combining-and-retiring-rules.md), [1192e](1192e-a-prove-step-proves-each-kept-rule-before-the-list-is-asked.md), [1751](1751-an-answer-and-a-same-recipe-restart-teach-no-recipe-command-sign.md), [1925](1925-the-learnings-input-holds-the-batches-since-the-last-answered-list-within-a-budget-and-a-too-long-prompt-is-named.md) and [2061](2061-the-cropper-proposes-a-do-not-apply-when-for-a-rule-argued-as-not-applying-in-more-than-one-batch.md) · Extended by [0908g](0908g-repitch-waits-for-a-person-then-a-read-only-cropper-proposes-what-the-brewery-keeps.md)

## Context
The brewer that proposes what the Brewery learns needs what the store holds across batches: what each attempt handed over, what it took, what a person's choices showed about a wrong recipe, and which earlier proposals a person accepted.
The fold kept none of the last two, since 0908a folds nothing from `accepted` and a Stuck or a recipe choice is replaced by the next.
A handover is model text written after reading an outside order, and 0340 keeps it out of every later prompt.

## Decision
- A brewer input `from: "learnings"` is one text built by `learningsInput(state, rulesAtBase)` from the fold, with no model: the rules the base holds, then each batch in the store's order, one line per fact, each line starting with its batch.
  - Per step, in the order the steps were first scheduled, and per attempt by number: its receipt (`receiptParts`) with or without a handover, then its handover lines, a line a later attempt repeated once.
  - The three signs: a person's answer that chose a recipe other than the one the question recommended (with the question and what it offered), a recipe command (the recipe it changed), and a Stuck that a findings route ran out of rounds in (its step and open findings).
  - A list a person answered: its proposals as the question numbered them, and `accepted:` with the numbers, or `none`.
- The fold keeps these as `Batch.taught`, in the order they came: a reminder of a Stuck adds nothing, and an answer or a choice no question waited for adds nothing.
- The text reaches the prompt as an input of its own, between the prompt's nonce tags like any input: a line holding the nonce refuses the plan. Every model value is written on one line.
- A brewer that does not ask for `learnings` gets none, and no handover of an earlier batch reaches it.
- The rules at the base are not read yet: the attempt plan passes none.

## Consequences
- A handover now reaches a prompt, only that of a brewer a Brewery file lets ask for `learnings`; every other reader of a handover stays as 0340 has it.
- The text grows with the store: no limit is set on it yet.

## Alternatives considered
- **Read the events in the input instead of the fold:** the function then takes the log, and no other reader of a batch can use what it keeps.
- **Count each sign against the recipe set the Brewery had:** no event records it for a recipe command or a Stuck.
