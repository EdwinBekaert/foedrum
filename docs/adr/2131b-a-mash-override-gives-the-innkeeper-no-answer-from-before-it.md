# 2131b. A mash override gives the Innkeeper no answer from before it

Date: 2026-12-22 · Status: Accepted · Amends [0374](0374-foedrum-mash-override-asks-the-innkeeper-again-for-an-issue-with-a-recipe.md) (the Innkeeper an override asks again is not given the answers from before it) and [0059](0059-attempt-plans-from-the-brewer-of-the-step.md) (a new session is not given every round's answers of its step: an override cuts some)

## Context
`foedrum mash <n> --override` asks the Innkeeper again, so that the recipe is decided again ([ADR 0374](0374-foedrum-mash-override-asks-the-innkeeper-again-for-an-issue-with-a-recipe.md)).
The new attempt was still given every earlier answer of its step ([ADR 0059](0059-attempt-plans-from-the-brewer-of-the-step.md)), so the Innkeeper suggested the earlier choice because the person had already made it, and the order had to be cancelled and ordered again (#2131).

## Decision
- **An override cuts the answers given to `mash-in` before it.** No attempt scheduled after the override is given one, in its own input or in a later rebuild.
  An attempt scheduled before it is still rebuilt with what it read.
- **Answers given after the override reach the Innkeeper**, also one given before the new run's first attempt started.
- **Nothing else cuts an answer**: a rewind, `foedrum recipe`, an answer that chooses a recipe and `foedrum mash` without `--override` keep them all, and so do the answers to the steps of other recipes.
- **The fold works the cut out from the log.** It knows an override by the reason of its `batch.recipe_chosen`, `MASH_OVERRIDE_REASON` (`src/engine/recipe-label.ts`), and notes on each cut answer the step's latest attempt then (`Input.cutAt`).
  No event or field is new.

## Consequences
- A second suggestion is made from the order as it is, not from what the person answered the first time.
- A `--note` typed with a cut answer is one of the batch's decisions, so it still reaches every later attempt among `decisions`, the Innkeeper's included ([ADR 1832](1832-a-person-s-answer-and-rewind-notes-travel-with-the-batch-as-decisions.md)).
- The reason's words are part of the log's meaning: rewording them would stop the cut for the overrides already recorded, and a `foedrum recipe` given the very same words as its reason cuts too.
- An existing Brewery need change nothing by hand: an override already in the log cuts the same way.

## Alternatives considered
- **Cut at the current run's first attempt of each step.** A rewind and every recipe choice start a run too, and an answer given after the override but before the run's first attempt would be dropped.
