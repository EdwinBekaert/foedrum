The learnings input gives the proposing brewer every batch's handovers, receipts and signs

## Today

The brewer that proposes what the Brewery learns needs what the store holds across batches: what each attempt handed over, what it took, what a person's choices showed about a wrong recipe, and which earlier proposals a person accepted. The fold keeps none of the last two. A handover is model text written after reading an outside order, and ADR 0340 keeps it out of every later prompt.

## What to build

- A brewer input `from: "learnings"`: one text built from the fold with no model, the rules the base holds, then each batch in the store's order, one line per fact, each starting with its batch.
- Per step and per attempt: its receipt, with or without a handover, then its handover lines, a line a later attempt repeated once.
- The three signs of a wrong recipe: a person's answer that chose a recipe other than the one the question recommended, a recipe command (the recipe it changed), and a Stuck that a findings route ran out of rounds in.
- A list a person answered: its proposals as numbered, and `accepted:` with the numbers, or `none`.
- The fold keeps the signs as `Batch.taught`, in the order they came.
- The text reaches the prompt between the nonce tags like any input; a brewer that does not ask for `learnings` gets none.
- A decision record (ADR 0908d) says so.
