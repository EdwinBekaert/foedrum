# 1996a. An unconfirmed bug report is suggested the infection check, and a verdict recipe is always offered

Date: 2026-12-19 · Status: Accepted

## Context
A claimed bug report is brewed by the recipe `infection-check`, which checks the report before any fix is built ([ADR 1732](1732-a-claimed-bug-report-is-brewed-by-the-infection-check-recipe-in-one-batch.md)).
Pint's and Deep-brew's guidance send a report nobody has confirmed to it, but the Innkeeper, which asks which recipe brews an order, had no such rule: it judged a report by what its fix could reach, and its question offered only the options the model chose to list.
A question without `infection-check` leaves the person no way to choose it short of a `recipe:infection-check` label.

## Decision
- **The Innkeeper's text (version 13, #2003) suggests the verdict recipe for a bug report without evidence of the bug**, whatever the change could reach. A cause the report names is not evidence: only a failing test, a repro the Brewery itself ran, or a confirming comment whose author is `OWNER`, `MEMBER` or `COLLABORATOR` counts.
- **A recipe with a verdict step is always an option of a recipe choice's question.** `loadRecipes` names, on the step that chooses the recipe, the choices whose recipe has a step that `chooses` a `verdict` (`StepBrewer.verdicts`, in the order of the choices); the step's out doc schema adds each to the question's options when the model left it out, after the options as written, and lists one the question already has once.
- **A Brewery with no verdict recipe keeps the options as written**, and an option the Brewery lacks is refused as before.
- **Only the step that chooses the recipe is given the list**: a plan's recipes and the recipes input of other brewers are unchanged.

## Consequences
- A person can always choose `infection-check` at the Innkeeper's question, whatever the model offered.
- The question may offer more options than the model wrote; its suggestion and reason are kept as written.
- A new recipe with a verdict step is offered at the question with no change to the Innkeeper's text.

## Alternatives considered
- **Only the Innkeeper's text.** A model can leave the recipe out of its options however the text asks; the engine's rule does not depend on it.
- **Naming `infection-check` in the engine.** A Brewery may replace or drop the recipe; the verdict step is what makes a recipe a check of an order, and it needs no name.
