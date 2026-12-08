# 0908c. A recipe choice records the recipes the Brewery had

Date: 2026-12-08 · Status: Accepted · Extends [0232](0232-foedrum-mash-routes-an-issue-to-the-innkeeper-whose-question-the-answer-chooses-the-recipe-by.md) and [0449](0449-foedrum-serve-routes-a-claimed-order-with-no-recipe-label-to-the-default-recipe.md) (the fields of `batch.recipe_chosen`: it gains `offered`)

## Context
A batch's recipe choice records the recipe and, for an answer to the Innkeeper, the recipe its question suggested (ADR 0449).
A later reader that counts how often a choice differed from a suggestion needs the recipes the Brewery had at that moment: a recipe file can be added or removed afterwards, and a `foedrum recipe` change or a batch returned to Stuck has no other event that holds the set.

## Decision
- `batch.recipe_chosen` gains a required `offered`: the names of the Brewery's recipes at the choice, the chosen one among them.
- `decide` writes it from the recipes it is given, for a route by a label or the router, for `foedrum recipe` and for the answer to the Innkeeper's question, so no caller sends it.
- `Recipes` gains `names()`, which returns every recipe the Brewery has, not only those the Innkeeper is offered.
- The batch does not fold `offered`: a reader takes it from the event.

## Consequences
- Every event builder and fixture of the choice carries `offered`.
- The set at a choice stays after a recipe file changes.
- A Brewery's event log is never rewritten, so a stored `batch.recipe_chosen` without `offered` no longer loads, from the local store and from the state branch alike (a restore parses every event the branch holds, and the engine never rewrites the branch). 
- An existing Brewery starts a new log by hand, with `foedrum serve` stopped: it moves the SQLite store aside, renames the remote `foedrum/state` branch (`git push origin foedrum/state:refs/heads/foedrum/state-old`, then `git push origin --delete foedrum/state`), and removes the state worktree and the local `foedrum/state` branch of its clone.
- The next start finds neither the branch nor a pushed marker and begins an empty one; the old history stays in the moved store and in `foedrum/state-old`.

## Alternatives considered
- **Only the options of the Innkeeper's question:** a route or a `foedrum recipe` change has no question, so the set would be missing for them.
- **An optional `offered`:** the old log would keep loading, but the design has no choice without a set and a writer could leave it out; the order asks for a required list.
