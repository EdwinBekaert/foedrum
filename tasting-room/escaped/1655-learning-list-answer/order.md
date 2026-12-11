A learning batch lists proposed rules and guidance changes, and a person accepts them by number

## Today

A batch that learns from earlier batches proposes rules and guidance changes, and a person decides which the Brewery keeps. The Brewery has one such place today: a recipe choice, whose answer chooses a recipe. A list of proposals needs the same stop, but its answer is a set of numbers, and the proposals come from a model.

## What to build

- A step's `chooses` is `"recipe"` or `"proposals"`; the load refuses a step with the wrong one for its brewer's out doc schema.
- The out doc of the proposing brewer is `needs_input` with `proposals`, each an `id`, a `kind`, a `text`, a `scope`, a `recipe` the Brewery has and its `sources`; the engine builds the one question from them, with an option for each and `none`.
- The answer is numbers separated by commas, each once, or `none`; `decide` refuses any other form, naming the line to type.
- An accepted answer is recorded as `batch.resumed` with `accepted`, and the batch goes on to the step after.
- The design pages for the events and the recipes, and a decision record (ADR 0908a), say so.
