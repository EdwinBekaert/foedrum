The learnings input: every batch in the store as engine counts and quoted model text for a brewer, built with no model

Note on the order as given: on 8 December at 13:40 UTC the maintainer dropped sub-order `recipe-set` (foedrum-brewery#237) from batch `foedrum-908` with the reason "offered is not needed: an Innkeeper question already records its options", and at 13:41 UTC edited issue #238 to remove "with their offered sets" / "with offered sets". Batch 238-1 was ordered at 16:14 UTC, after both. The plan entry in section 2 is the stored text from before that edit, so it still names the offered sets and the dependency on `recipe-set`.

Sub-order `learnings-input` of #234, from the plan of batch `foedrum-908` (ADR 0285).

- Builds in EdwinBekaert/foedrum: from: 'learnings' builds one text from the fold: handovers by batch, step, attempt; every attempt's receipt, with or without a handover; the three signs; earlier lists and acc…, about 900 lines
- Done when: learnings.test.ts folds handovers, an attempt with no handover, the 3 signs, an earlier list's accepted numbers, a rule at base, a batch after the last list: the text holds each and…
- Recipe `deep-brew`: It reads every batch the store holds (a loop over every item) and opens a path from earlier model text to a later prompt. It takes list-answer's proposal schema and accepted field, and recipe-set's o…
- ADR id `0908d`: a new record of this sub-order is `docs/adr/0908d-<slug>.md`, titled `# 0908d. <title>` (ADR 1455)

<!-- foedrum:["foedrum-908","plan.learnings-input.issue"] -->


## 2. Plan entry `learnings-input` (batch `foedrum-908`, plan attempt 4)

- id: learnings-input
- title: The learnings input: every batch in the store as engine counts and quoted model text for a brewer, built with no model
- repo: EdwinBekaert/foedrum
- size: about 900 lines; mechanism: from: 'learnings' builds one text from the fold: handovers by batch, step, attempt; every attempt's receipt, with or without a handover; the three signs with their offered sets; earlier lists and accepted numbers; current rules; new since the last list
- doneWhen: learnings.test.ts folds handovers, an attempt with no handover, the 3 signs with offered sets, an earlier list's accepted numbers, a rule at base, a batch after the last list: the text holds each and every attempt's receipt, marks that batch new; prompt.ts calls handovers another model's text
- touches:
  - src/engine/learnings.ts (new)
  - src/engine/fold.ts
  - src/schemas/brewer.ts
  - schemas/brewer.json
  - src/brewers/attempt-plan.ts
  - src/brewers/attempt-plans.ts
  - src/brewers/prompt.ts
  - test/unit/learnings.test.ts (new)
  - test/unit/attempt-plans-learnings.test.ts (new)
  - test/unit/brewer.test.ts
  - docs/design/recipes/brewers.md
- dependencies: [{"on":"list-answer","kind":"code"},{"on":"recipe-set","kind":"code"}]
- recipe: deep-brew (why: It reads every batch the store holds (a loop over every item) and opens a path from earlier model text to a later prompt. It takes list-answer's proposal schema and accepted field, and recipe-set's offered list.)

## 3. Parent order EdwinBekaert/foedrum#908: A recipe proposes house-yeast rules and recipe guidance changes from what batches repeated, and a person decides the list by numbers
## Today

Since #878, a brewer's out doc may end with up to three handover lines, kept on `step.finished` (`handover`, `src/schemas/events.ts:908`) and shown by `foedrum handover <n>`. No later brewer reads them (ADR 0340), and nothing reads them across batches. Each attempt also records its receipt (turns, tool errors, denied calls, tokens, time) and the house-yeast rules it was given and cut (`houseYeast`, `src/schemas/events.ts:904`).

Two signs that a recipe was the wrong choice are already recorded:
- a person changed a batch's recipe after it started (`batch.recipe_chosen` with source human; `humanChoices` and `runStarts` in `src/engine/fold.ts:353`, `:393`, `:751-754`);
- a batch went Stuck with its review rounds used up (`roundsOut`, `src/schemas/events.ts:589`).

A third comes with #1197: the person answers the Innkeeper's suggestion with another recipe.

Recipe guidance (`chooseWhen`, `notWhen`, `bestUsed`) lives in each recipe file (`RecipeGuidance`, `src/schemas/recipe.ts:363`, ADR 0375), and the Innkeeper reads it through the `recipes` input (`recipesInput`, `src/brewers/attempt-plan.ts:378`).

ADR 0015 plans promotion of house-yeast rules for M4, and nothing does it yet in the engine. `/brew-review` already counts lessons across reviews: a lesson has an id (`HouseYeastCandidate`, `src/schemas/house-yeast.ts:28`), and `proposeRule` (`scripts/house-yeast/core.ts:70`) proposes a rule once a lesson is seen in 2 reviews; `recurringRules` (`:116`, ADR 0315) finds rules flagged again. `foedrum answer` hands its text to the session that asked (ADR 0118), so nothing records what a person accepted from a list. On the Foedrum Brewery's batches #17 to #28 there were 9 handover lines in 11 batches: 7 from maltster-map about where things are in the code, and 2 ways of working from writers. None repeated.

## What to build

Decided with the maintainer on 2026-11-26 (the comments below).

- [ ] **A repeat setting in the Brewery's `foedrum.jsonc`,** default 2, beside `defaultRecipe` (`src/schemas/brewery-config.ts:253`), with `schemas/foedrum.json` generated again. While the recipe is tried out, the Foedrum Brewery sets it to 1.
- [ ] **A new recipe, started as rack is (ADR 0383):** a Brewery issue labelled with its name, and a gate the person approves.
- [ ] **`proposeRule` and `formatRule` move from `scripts/house-yeast/core.ts` into `src/brewers/house-yeast.ts`,** so the list and `/brew-review` count a lesson the same way, through one counter.
- [ ] **An input built from the store with no model** (a new `from: 'learnings'` in `inputsOf`, `src/brewers/attempt-plan.ts:429`), reading every batch the store still holds** (about the last 30 days, until rack archives them, ADR 0419). It includes:
  - handover lines with their batch, step and attempt;
  - each attempt's receipt counts;
  - the wrong-recipe signs, the third once #1197 records it: an answer to the Innkeeper that chose another recipe than it suggested (decided 2026-11-27). Each is counted against the recipes the Brewery had at the time, since the Innkeeper and the person chose from the same set;
  - the current rules;
  - the person's answers in earlier learning batches.

  "Since its last run" only marks which proposals are new.
- [ ] **A lens brewer that writes one numbered list:**
  - **New rules,** ways of working only. A lesson about where things are in the code is left out, because maltster-map maps the code at the start of every nip and deep-brew batch (ADR 0395). Each rule says when it applies, in the wording #1162 gives `/brew-review`. Lessons worded differently are matched as one. A lesson is counted once per batch, and proposed once it reaches the setting.
  - **Recipe guidance changes,** from the wrong-recipe signs, under the same threshold.
  - **Each proposal shows its evidence:** the source handover lines and batches, and those attempts' turns, tool errors, denied calls, tokens and time.
- [ ] **A rejected proposal is counted again only from batches that finished after the rejection,** and comes back marked "rejected on <date>, seen again in #a, #b". A rejection is read from the learning batch that recorded it, so its mark goes when rack archives that batch; every batch still in the store then finished after it, so the counting rule still holds.
- [ ] **The list is the batch's question.** The person answers it with the numbers they accept (`foedrum answer`, for example `1,3`). The engine reads the numbers and records them on the batch, so #1190 reads what was accepted as a fact, not from the model's reply; an answer with no numbers accepts nothing. Until the proof run is built, the list says "proof not run yet".
- [ ] docs/design/house-yeast.md and the recipes pages say it.
- [ ] A new ADR, number 0442, citing ADR 0015, ADR 0340 and ADR 0375.

**Compatibility:** none before the first publish (M7): change a format, field or name everywhere at once, with no optional field, alias or fallback kept for data written before it.

**Recipe:** deep-brew. It opens the one path from model text to later prompts, through a person's decision.

Size: about 450 lines of src, 900 of tests and 180 of defaults and docs, about 2,300 with review rounds (the code read on 2026-11-26, checked again on 2026-11-27: the shared counter's move, the recorded answer and the third sign).

Blocked by: nothing.


