# 0533. `fix all` and `ignore all` answer every open finding of a findings stop

Date: 2026-12-04 · Status: Accepted · Amends [0469](0469-a-person-answers-the-open-findings-of-a-findings-stop-with-fix-and-ignore-by-their-numbers.md) (the words of a findings answer)

## Context
A findings answer is `foedrum answer <n> fix 1,3 ignore 2` ([ADR 0469](0469-a-person-answers-the-open-findings-of-a-findings-stop-with-fix-and-ignore-by-their-numbers.md)), so a person who wants every open finding fixed, or ignored, had to read `foedrum stuck`, count the findings and type every number. `foedrum answer 95 fix all` was refused as a list that is not numbers.

## Decision
- **`all` stands for every open finding of the stop**, for `fix` and for `ignore`: `foedrum answer <n> fix all` marks every open finding fix and starts the fix round, `foedrum answer <n> ignore all` marks every one ignore and goes on as a skip does. `--note` works with `fix all` as with numbers.
- **`all` is the only list given.** `fix all ignore 2`, `ignore all fix 1` and `fix all ignore all` are refused with why (`all` already names every open finding) and the line to type, and nothing is appended. `all` inside a list (`fix 1,all`) is refused as before, with the line of ADR 0469.
- **The engine turns `all` into the numbers.** `findingsWords` (`src/cli/findings-words.ts`) reads `all` as the whole list, and `answerFindings` (`src/engine/decide.ts`), which already holds the stop's `roundsOut.open`, replaces it with every number from 1 to the count of open findings before its check that every open finding is in exactly one list, which stays. So the check, the `--note` rules and the `batch.resumed` event, which keeps numbers, read as they did, and a stop that lists only some of its findings is refused before `all` is read, as it is for numbers ([ADR 0491](0491-a-findings-answer-is-kept-past-a-recipe-choice-and-a-resume-and-a-stop-that-offers-none-says-why.md)).
- **The line `foedrum stuck` shows stays** `foedrum answer <n> fix <numbers> ignore <numbers>`: the line stays short, and `all` is a shortcut a person finds in the command's documentation.

## Consequences
- A person who accepts or rejects every open finding types one word and no longer counts.
- The engine is the only place that turns `all` into numbers for the check and the `batch.resumed` event. The CLI makes the numbers 1 to the count of open findings once more, from the `open` it already reads from the state, only to ask which fixes are about a test file the Gauger committed ([ADR 0506](0506-a-fix-on-a-finding-about-a-test-the-gauger-committed-goes-to-the-gauger-first.md)); it does not read the state a second time.

## Alternatives considered
- **Turn `all` into the numbers in the CLI.** It reads the state, but `findingsWords` would need the count of open findings, and a stop that lists only some of them would have to be told apart there too.
- **Name `all` in the line `foedrum stuck` shows.** It would lengthen a line the stuck text, the status comment, serve and the watch board repeat, and change every test that pins it.
