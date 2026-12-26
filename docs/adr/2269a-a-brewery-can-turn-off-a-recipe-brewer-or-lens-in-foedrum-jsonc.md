# 2269a. A Brewery can turn off a recipe, brewer or lens in foedrum.jsonc

Date: 2026-12-26 · Status: Accepted · Amends [0098](0098-foedrum-s-defaults-load-under-the-brewery-s-files-and-a-brewer-input-can-name-a-lens.md) (a default can be turned off, in place of "there is no way to drop a default without replacing it"), [0232](0232-foedrum-mash-routes-an-issue-to-the-innkeeper-whose-question-the-answer-chooses-the-recipe-by.md) (a recipe turned off is not among the Innkeeper's choices) and [1996a](1996a-an-unconfirmed-bug-report-is-suggested-infection-check-and-a-verdict-recipe-is-always-offered.md) (a verdict recipe turned off is not added to the question)

## Context

A Brewery gets every default of Foedrum's, and each default recipe it keeps is one an order may be routed to.
The only way to be rid of one was to replace it with a file of its own.

## Decision

- **`turnedOff` in `foedrum.jsonc`** lists names to turn off by kind: `recipes`, `brewers` and `lenses` (`diff/<name>` or `plan/<name>`), each optional.
  A name of a default or of a Brewery file is taken alike.
- **Every file still loads.**
  Turning off takes away the offer and the start, never the file: a batch already on a recipe turned off goes on with it, with its brewers and lenses, also after a restart.
- **A recipe turned off is offered to nobody and starts no batch.**
  No Innkeeper, plan, walk-through or pilot's panel may name it, and its label, `foedrum recipe` and an answer at the recipe question are refused with one reason, which says the Brewery turned it off.
  A recipe with a verdict step is no exception: turned off, it is not added to the Innkeeper's question.
- **A load refuses what cannot be turned off**, one line for each name, in `foedrum serve`, `brew`, `resume`, `recipe`, `order` and `doctor`:
  a name no file has;
  a brewer or lens that a recipe not turned off, or a brewer one of those runs, still needs, naming who needs it;
  what Foedrum starts by its name (the recipes `rack`, `repitch`, `mash-in`, `guest-tasting`, `nip` and `split-batch`, and the brewer `sanitizer`, whose lenses count as needed), naming what starts it;
  and the recipe of `defaultRecipe` or of an entry of `schedules`, naming that setting.
- **`foedrum doctor` lists what is turned off** in one line.

The rules are [configuration](../design/recipes/configuration.md)'s.

## Consequences

- An existing Brewery need do nothing: without `turnedOff` nothing is turned off.
- A name Foedrum later removes from its defaults stops the load until the Brewery takes it out of `turnedOff`.
- A command that reads the Brewery's recipes now reads `turnedOff` from `foedrum.jsonc`, and stops on a file it cannot read that key from, so a mistake never turns a recipe back on.

## Alternatives considered

- **Not loading what is turned off:** a batch already on the recipe would lose its next step, and its brewers and lenses.
- **Turning off the brewers and lenses of a recipe with it:** another recipe may need them, and the Brewery would not see which names are off.
