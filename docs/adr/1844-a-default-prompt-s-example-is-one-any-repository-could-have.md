# 1844. A default prompt's example is one any repository could have

Date: 2026-12-14 · Status: Accepted · Amends [1748](1748-the-diff-lenses-and-the-writing-brewers-name-the-kinds-the-review-found.md) (the kinds the lenses and the writing brewers name keep no example from Foedrum's own code, which moves into Foedrum's house yeast).

## Context
ADR 1748 had the default diff lenses and the Cellarman's and Gauger's prompts name six kinds the review after the pull request opens found, and said a name from Foedrum's own code (`withoutSecrets`, a parallel group) is an example of a kind, never its only form.
The defaults ship to every Brewery, for repositories in any language.
A brewer working on another repository cannot find `withoutSecrets`, a step that chooses proposals inside a parallel group, an old answer counted as a command, `test/helpers/` or `src/schemas`, and may look for the wrong thing.
Foedrum's own repository already has a place for rules only its code needs: its repository layer of house yeast, `.foedrum/house-yeast/` ([house yeast](../design/house-yeast.md)).
Its rules are scoped by globs and, for a Taster, a lens; the Gauger and the Cellarman get every rule that matches the change, with no budget.

## Decision
- **A default prompt's example is one any repository could have.** Each kind stays, in general words:
  - the filter: the repository's own filter for secrets in outgoing text, when it has one;
  - the recipe shape: a run of several steps (a pipeline, a workflow, jobs side by side) where one step waits for a person, ends the run early or runs beside others, and the run must still end;
  - the old answer: an old record read as a newer kind it now resembles;
  - the test helpers: the repository's test helpers and fakes.
  The correctness lens's "Recipe shapes" kind is named "Shapes of a run".
- **A name from Foedrum's own code goes into Foedrum's house yeast.** Two rules in `.foedrum/house-yeast/` keep it: `outgoing-text-passes-without-secrets` (globs `src/**/*.ts`, lens `security`, from #1745) and `parallel-group-step-ends-its-batch` (globs `src/engine/**/*.ts` and `src/schemas/recipe.ts`, where a parallel group is defined, lens `correctness`, from #1655).
  The loader already refuses a child of a group that chooses proposals or waits for a person ([ADR 1752](1752-a-step-whose-answer-a-person-gives-is-no-child-of-a-parallel-group.md)); the second rule is kept beside that refusal for what it does not catch: an engine change that weakens it, and a child that ends the batch inside a group.
- **The Cellarman goes to version 38 and the Gauger to version 31**, as their prompts change.
- **`docs/design/recipes/tasting.md` describes the lenses in the same general words.**

## Consequences
- A brewer on another repository looks for its own filter and its own runs of steps, not for names it cannot find.
- Foedrum's own batches and sessions still get the Foedrum names, through the rule selection that exists today, and `.claude/rules/house-yeast/` is regenerated from the two rules.
- On Foedrum's own code, a rule reaches a brewer only once the batch's change touches a file its globs match, where the lens and brewer text gave the name on every change. A Taster gets it within its lens's budget, and only through the lens the rule names. The Cellarman, and the Gauger from its second attempt, get it with no budget. The Gauger's first attempt has changed nothing yet, so it gets neither name ([house yeast](../design/house-yeast.md)).

## Existing Brewery
Nothing by hand: a Brewery with no copy of a default lens or brewer reads the new text at its next run. A Brewery with its own copy of a changed lens or brewer keeps the old text until it copies again.

## Alternatives considered
- **Keep the Foedrum names beside general words:** they still send a brewer on another repository looking for what it cannot find, and Foedrum's house yeast already reaches Foedrum's own batches.
- **Drop the Foedrum names:** the rules came from measured misses in Foedrum's own reviews, so Foedrum's own batches keep them, scoped to the code they are about.
