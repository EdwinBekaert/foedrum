# 0908a. A learning batch lists proposed rules and guidance changes, and a person accepts them by number

Date: 2026-12-08 · Status: Accepted · Extends [0232](0232-foedrum-mash-routes-an-issue-to-the-innkeeper-whose-question-the-answer-chooses-the-recipe-by.md) (a step whose answer acts on the question's options: `chooses` gains `"proposals"`) · Amended by [0908d](0908d-the-learnings-input-gives-the-proposing-brewer-every-batch-s-handovers-receipts-and-signs.md), [0908e](0908e-a-learning-list-offers-only-the-proposals-that-enough-batches-cite.md), [0908f](0908f-an-option-of-a-learning-list-quotes-the-evidence-of-its-sources.md), [1189](1189-the-learning-list-proposes-curating-the-house-yeast-merging-combining-and-retiring-rules.md), [1190a](1190a-a-learning-list-proposal-names-the-repository-scope-and-field-it-is-written-to.md), [1679](1679-foedrum-answer-takes-a-note-on-every-answer-and-each-stop-names-its-exact-line.md), [1730](1730-a-check-of-a-bug-report-that-says-no-stops-with-its-evidence-and-a-person-closes-the-report-or-brews-it-anyway.md) and [1752](1752-a-step-whose-answer-a-person-gives-is-no-child-of-a-parallel-group.md) · Extended by [0908g](0908g-repitch-waits-for-a-person-then-a-read-only-cropper-proposes-what-the-brewery-keeps.md)

## Context
A batch that learns from earlier batches proposes rules and guidance changes, and a person decides which the Brewery keeps.
The Brewery has one such place today: a recipe choice, whose answer chooses a recipe.
A list of proposals needs the same stop, but its answer is a set of numbers, and the proposals come from a model, so the text a person reads and the recipe name that later becomes part of a file path are a model's.

## Decision
- **A step's `chooses` is `"recipe"` or `"proposals"`.**
  A brewer whose out doc schema is `learningList` needs `"chooses": "proposals"` on its step, and the other way round, as `recipeChoice` needs `"recipe"`; the load refuses a step with the wrong one, naming the one to give.
  A recipe with such a step is never offered as a choice, and its brewer is given the Brewery's recipes the load offers.
- **The out doc is `needs_input` with `proposals` and no `questions`.**
  A proposal is an `id` (one path segment), a `kind` (`rule` or `guidance`), a `text` and a `scope` (one line of at most 300 characters each), a `recipe` the Brewery has, and its `sources`, each a batch, a step and an attempt.
  A list holds one to twenty proposals; a `done`, a question of its own, a text of two lines, an id that is not path-safe or a recipe the Brewery lacks fails the attempt retryably.
  The out doc is read as the contract's `needs_input` with the engine's question, so nothing downstream reads proposals.
- **The engine builds the one question,** `Which proposals do you accept?`, with an option `<n>. <kind>: <text> (<scope>)` for each proposal, numbered from 1, then `none`, which it recommends.
  Two model-written copies of one text could drift; one built from the proposals cannot.
- **The answer is numbers separated by commas, each once, or `none`.**
  `decide` counts the proposals from the question's options and refuses a number past the last, zero, a number twice, a sign, a fraction, a hexadecimal or exponent form, a leading zero, an empty place or any other word, naming the answer and the line to type; the batch is then still Stuck.
  An accepted answer is recorded as `input.received` at the step that asked and as `batch.resumed` with `accepted`, the numbers in the list (none as an empty list), which only an answer takes; the batch goes on to the step after, as a skip does.
  Nothing is folded from `accepted`: the step that acts on it reads the event.

## Consequences
- `foedrum answer <n> 1,3` and `none` need no new command: the answer is the question's one answer, and `decide` reads it.
- `schemas/recipe.json` and `schemas/event.json` change: `chooses` is an enum, and `batch.resumed` has `accepted`.
- An older Foedrum cannot read a `batch.resumed` that has `accepted`.

## Existing Brewery
Nothing by hand: no shipped recipe has a step that chooses proposals, and a `chooses` of `"recipe"` reads as before.

## Alternatives considered
- **The cropper writes the question and the engine checks it against the proposals:** two copies of one text to compare.
- **The accepted numbers as a new event type:** every exhaustive switch over events would change; a field on `batch.resumed` follows how a findings answer records its numbers.
