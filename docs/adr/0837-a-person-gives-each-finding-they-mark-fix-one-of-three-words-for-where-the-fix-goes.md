# 0837. A person gives each finding they mark fix one of three words for where the fix goes

Date: 2026-12-08 · Status: Accepted · Amends [0469](0469-a-person-answers-the-open-findings-of-a-findings-stop-with-fix-and-ignore-by-their-numbers.md) (an answer's `findings` may carry a word per fix number), [0221](0221-foedrum-lenses-reports-each-lens-s-findings-their-ends-and-its-tokens.md) (`foedrum lenses` prints how many fixed findings were given each word)

## Context
A Taster's finding ends fixed, dismissed, pre-existing or open, and when the rounds run out a person answers the open findings with `fix` and `ignore` ([ADR 0469](0469-a-person-answers-the-open-findings-of-a-findings-stop-with-fix-and-ignore-by-their-numbers.md)). Nothing records why the brewer missed a finding that a person then fixed, so nothing says whether to fix what the brewer was given, add a check, or fix Foedrum itself. The split comes from OpenRig's `docs/reference/wave-sdlc.md` (context gap, judgment gap), which records and counts nothing in code.

## Decision
- **Three words, each naming where the fix goes.** `context`: what the brewer was given lacked it (the issue, the plan, its inputs, the map; a wrong plan or ADR counts here). `call`: the brewer had what it needed and judged wrong; the fix is a check or a test. `engine`: Foedrum's own machinery blocked a right move (a guard, a route, a missing command).
- **The person gives the word**, never a brewer. A brewer's own word may be measured against it later.
- **`foedrum answer <n> fix 1:call,3:context ignore 2`**: a word follows a fix number after a colon. A fix number with no word is allowed and counts as no word. An unknown word, a word in capitals, a word on an ignored number and two words on one number are refused with the three words named and the line to type.
- **The word is recorded on the `batch.resumed` event of the answer**, in `findings.words`: for each word, the fix numbers given it, beside `fix` and `ignore`. It is absent when no number was given a word. The event schema and the engine refuse a word on a number that is not in `fix`, and a number given two words.
- **The fold keeps each fix with its word** on the batch, with the step and attempt that raised the finding, so the count follows the lens of that attempt's recipe and step. A finding no attempt of the batch raised has no lens and is not kept.
- **`foedrum lenses` prints, per lens, `fixed by word:`** after how the findings ended, with the non-zero counts of `context`, `call`, `engine` and `no word`; a lens no person fixed a finding of prints no such line. The split by model does not count words.
- **A consultant's hand fix** is a fix a person makes outside `foedrum answer`; it has no code path in Foedrum, so its word is recorded by hand in the table of issue #1211, in the same three words.

## Consequences
- A pull request's fixes can be counted per lens by the reason they were needed, so a lens that mostly shows `context` points at what the brewer is given, and one that shows `call` at a check or a test.
- Before the first publish (M7) nothing old has to keep working; the word is optional because a person may not give one.

## Alternatives considered
- **A word from the brewer.** It would measure the brewer against itself; the person's word is the reference to measure a brewer's against later.
- **A new event for the word.** `batch.resumed` already records the answer, who gave it and from where.
- **A word per finding on ignore too.** An ignored finding has no fix to place.
