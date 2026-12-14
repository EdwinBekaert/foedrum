# 0908f. An option of a learning list quotes the evidence of its sources

Date: 2026-12-09 · Status: Accepted · Amends [0908a](0908a-a-learning-batch-lists-proposed-rules-and-guidance-changes-a-person-accepts-by-number.md) (an option is `<n>. <kind>: <text> (<scope>)`: it now goes on with the evidence of its sources) and [0340](0340-a-brewer-s-handover-is-kept-as-a-proposal-and-reaches-no-later-prompt.md) (a handover line is shown in an option's quoted evidence, as well as through `foedrum handover`) · Amended by [1192h](1192h-the-learning-list-marks-each-rule-by-its-proof-run.md) and [1688](1688-an-option-of-a-learning-list-shows-the-first-five-sources-of-a-proposal-once-each.md)

## Context
A person accepts a proposal by its number, from the words of the model that proposed it.
The batches the proposal cites hold what their brewers handed over and what their attempts took, and a person who has only the proposal cannot weigh it against them.
Those handover lines are model text written after outside orders, so an option that holds one must not let it pass for a line of the list.

## Decision
- `learningQuestion(proposals, refused, state)` gives each option, after its proposal, the evidence of each source the store records as a finished attempt: `evidence <batch> <step>#<attempt>:`, then each handover line that attempt left, JSON-quoted, then its receipt counts in parentheses: time, turns, tokens, denied calls and tool errors.
- An option stays one line: JSON escapes the line breaks of a handover line, and the Unicode line and paragraph separators are escaped too, so no line of a source starts an option, ends the list or looks like an answer.
- A source the store does not record, or whose attempt did not finish, shows no evidence.
- The check's result carries the store it read, so the evidence is the one the check counted, read when the out doc is.

## Consequences
- The stored option strings, and so the `learnings` input a later list reads ([0908d](0908d-the-learnings-input-gives-the-proposing-brewer-every-batch-s-handovers-receipts-and-signs.md)), hold the quoted lines too, each on its own line as before.
- Wherever a question's options are printed (`foedrum stuck`, the status comment), they hold handover text in quotes.

## Alternatives considered
- **Evidence on lines of their own under each option:** the status comment joins a question's options on one line, so an option of several lines reads differently there.
