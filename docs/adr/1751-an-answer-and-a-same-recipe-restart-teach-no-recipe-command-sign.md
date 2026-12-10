# 1751. An answer and a same-recipe restart teach no recipe-command sign

Date: 2026-12-10 · Status: Accepted · Amends [0908d](0908d-the-learnings-input-gives-the-proposing-brewer-every-batch-s-handovers-receipts-and-signs.md) (which recipe choices are a sign)

## Context
The fold read a human recipe choice with no `suggested` as a recipe command, a sign of a wrong recipe.
An answer to the Innkeeper's question carried `askedBy` and no `suggested` until `suggested` was added, so replaying such a store made each of those answers a false sign.
A `foedrum recipe` that named the recipe the batch already had gave the sign `pint` to `pint`, though nothing about the choice was wrong.

## Decision
- A human recipe choice with `askedBy` is an answer, never a recipe command: with `suggested` it is a sign only when it differs from the recommendation, and with none it teaches nothing.
- A human recipe choice with no `askedBy` is a recipe command, and it is a sign only when it names a recipe other than the one the batch has.

## Consequences
- A replay of an older store shows fewer recipe-command signs in the learnings input, and marks fewer batches as signed for the learning list's check (ADR 0908e).
- The restart that keeps the recipe still keeps the step that asked, and the batch's recipe still keeps `suggested`.

## Alternatives considered
- **Read `suggested` alone, as before:** it takes every answer written before `suggested` for a command.
- **Drop the events of a same-recipe restart from the store:** the event is valid history, and the fold is where the signs are decided.
