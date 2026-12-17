# 1925. The learnings input holds the batches since the last answered list within a budget, and a too-long prompt is named

Date: 2026-12-17 · Status: Accepted · Amends [0908d](0908d-the-learnings-input-gives-the-proposing-brewer-every-batch-s-handovers-receipts-and-signs.md) (the input is no longer every batch in the store, and it has a limit) and [1797a](1797a-rebuild-makes-the-inputs-a-past-attempt-read-from-the-state-cut-at-its-start.md) (a rebuilt input is cut at the original's start and at the last answered list, within the budget)

## Context
0908d left the `learnings` input with no limit. The first scheduled repitch (Brewery #380) sent the Cropper a prompt of 6.8 million characters, about 12,000 lines of handover, receipt and house-yeast lines.
The API refused it before the model replied, with `invalid_request` and "Prompt is too long". The runner counts `invalid_request` before the first reply as a lasting environment error, so the batch stopped with "claude did not set up the session the runner asked for", which hides the cause, and a retry sends the same prompt.

## Decision
- `learningsInput` holds only the batches from the one that holds the list a person answered last (the list with the greatest `answeredAt`) to the end of the store. An earlier list's proposals were made from what came before it, so a repitch reads since its last run. While no list was answered, every batch counts, so the first run reads the most recent lines that fit.
- The text holds at most `LEARNINGS_BUDGET` characters (200,000, about 50,000 tokens). When the lines do not fit, it keeps the newest lines, in the store's order, and a line before them says how many older lines it left out. The header and the rules the base holds always stay.
- The rebuild's cut at the original's start (1797a) still applies first, then the cut at the last answered list, then the budget.
- A prompt the API refused before the model replied with `invalid_request` and a text that starts with "Prompt is too long" is no environment error of the session. The stream reports it as `promptRefusedAsTooLong`, the runner gives `AttemptFacts.promptTooLong` with the step, the size of the whole prompt and the size of each input (the plan's `inputSizes`, in the prompt's order, in characters), and `settleAttempt` ends the attempt blocked on the environment with a summary that names them. It is not retried.

## Consequences
- The Cropper sees fewer lines than the store holds: a lesson spread over more batches than fit is seen in part. Its brewer file says so, and that the note of omitted lines is not a lesson.
- A repitch's input no longer grows with the store, only with the batches since the last answer, and never past the budget.
- Only the lines are cut: a store whose base holds rules that alone pass the budget still gives a text past it. The rules are the base's, and curating them is the Cropper's work.
- A person reads at once which input made a prompt too long, and which step it was for.

## Alternatives considered
- **A budget on every input in the plan:** it would cut inputs whose every line matters, such as the order, and the refusal now names what to shorten.
- **Cut by the time of a line:** a batch has no single time, and `answeredAt`, which the fold already keeps, marks where an answer came.
