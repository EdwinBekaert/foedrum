# 1679. `foedrum answer` takes a note on every answer, and each stop names its exact line

Date: 2026-12-09 · Status: Accepted · Amends [0469](0469-a-person-answers-the-open-findings-of-a-findings-stop-with-fix-and-ignore-by-their-numbers.md) (`--note` is no longer refused on an answer that is not for the open findings) and [0908a](0908a-a-learning-batch-lists-proposed-rules-and-guidance-changes-a-person-accepts-by-number.md) (a choice of proposals takes a note too)

## Context
[ADR 0469](0469-a-person-answers-the-open-findings-of-a-findings-stop-with-fix-and-ignore-by-their-numbers.md) gave `foedrum answer` a `--note` for the fix round of a findings answer and refused it on every other answer. `foedrum --help` shows `answer <issue> <answers>... [--note <text>]` for every answer. On 2026-12-09 the maintainer typed `foedrum answer 247 "<answer 1>" "<answer 2>" --note "<what the ADR should say>"` at a stop that asked two questions. The answer was refused with `answer --note is for the fix round of a findings answer`, nothing was recorded, and the batch kept waiting while the maintainer thought it was answered.

The stop a batch waits at decides which words `answer` takes: one quoted answer for each question, `fix` and `ignore` by number or `all`, or `1,3` and `none` for proposals. `foedrum stuck` showed the options of a question stop but not the exact line, and the help and the missing-argument line showed none.

## Decision
- **`--note` is accepted on every answer that a brewer reads.** With a question's answers the note is recorded on the `batch.resumed` of the answer, and the resumed session is told it after the answers, as `A person's note with these answers:`, read for secrets line by line and cut to `MAX_ROUTE_INPUT_BYTES`, as a rewind's note is. With a choice of proposals it is recorded on the answer's `batch.resumed` beside `accepted`, and the attempt of the step after the choice is given it as one input of its own, `answer-note`, tagged as data, filtered and cut the same way, and so is a retry or an answered attempt of that attempt, as a rewind's note reaches them; no later round of that step and no later step is given it. With findings the note goes to the fix round as before.
- **An answer no brewer reads refuses a note.** The answer to a changed order, to a refused push and to a recipe choice leads to no session that would read it, so `decide` refuses a note there with why and the line to type, and records nothing, rather than losing it.
- **The fold keeps the note until the next attempt of the same decision is scheduled.** `step.scheduled` hands it to that attempt, after the steps the decision skips: into the answers of an answered attempt, or as the note of a choice of proposals, `Batch.answerNote`, bound to the attempt, and passed on to its retries and answered attempts alone: a retry or an answer of an attempt of a later round is given nothing. Any other event of the batch drops a note no attempt took, as when the step after the choice is the last, so no later attempt is given it. Only a brewer's attempt reads it: when the step after the choice is a check step, the note is recorded and read by no one. `batch.resumed` already has `note`.
- **Each stop names its exact line, each with `--note`.** `foedrum stuck` and the status comment's options show `foedrum answer <n> "<answer 1>" "<answer 2>" [--note "<text>"]` with one quoted answer for each question, `foedrum answer <n> fix <numbers> ignore <numbers> [--note "<text>"]` (with `fix all` in what it does), and `foedrum answer <n> 1,3 [--note "<text>"]` and `foedrum answer <n> none [--note "<text>"]` for a list of proposals, which the engine's question is told from a brewer's by its lessons. The stop of a recipe choice shows `foedrum answer <n> "<recipe>"` with no note, which the stop's reason tells by `choosesRecipe`, set when the step that asked chooses the recipe. `foedrum --help` lists the forms of the three stops under the table. `foedrum answer` with no issue lists the forms of every stop, and with an issue but no answer the forms of the stop that batch waits at, in one line after `missing <answers>`; where the stop cannot be read, the line says only what is missing.
- **A refused answer says what was wrong and the line to type, and records nothing.** A wrong count of answers and a wrong word for proposals end with the lines of the stop; the findings refusals already did.
- **The status comment's `Next:` line, serve's line and the brewer's `answer them in order` line are not changed.**

## Consequences
- A note typed with a question's answers or a choice of proposals is recorded and reaches the brewer, and a person is no longer told it was refused after the batch kept waiting.
- A person reads the form of the stop in the help, in `foedrum stuck` and in the refusal, so no form is guessed.
- A recorded note adds no event type and no field; the one new field, `choosesRecipe` on the reason of a stop, is absent unless the step that asked chooses the recipe.

## Existing Brewery
Nothing by hand. `foedrum answer` takes the note at the next run; no configuration, recipe or file of a Brewery changes.

## Alternatives considered
- **Keep refusing the note on a question and say so in the help.** The person who wants the brewer to know a thing with the answers has no way to say it but a comment on the issue.
- **Put the note on `input.received`.** The answer's events would hold the note twice for findings and proposals, which have it on `batch.resumed` already.
- **Give the note of a choice of proposals to every later round of the step after.** The note answers one list; a later round is sent back for another reason, and a person who wants more rewinds with a note ([ADR 1638](1638-a-rewind-note-reaches-every-later-round-of-its-step-until-a-later-rewind.md)).
- **Record a note on a recipe choice, a changed order or a refused push.** No brewer reads it there, so it would be kept and never read.
