# 1249p. A label's or the router's choice in a test names no person

Date: 2026-12-07 · Status: Accepted

## Context
[ADR 1249e](1249e-a-test-file-keeps-no-builder-of-one-event.md) takes the event literals and one-event builders out of the unit test files. recipe-label's `chose` built a person's choice of a recipe, and its tests made a label's or the router's choice from it by spreading it and changing `source`, cast to `Event`: those choices kept the person's `by` and `via`, which the schema gives only a person's choice.

## Decision
- **A test builds a label's or the router's choice with `recipeChosenBy.label` or `recipeChosenBy.router`**, which take no `by` or `via`, and never casts a person's choice into one. The fold keeps only the recipe, the reason, its type and the source of a choice that is not a person's, so no test reads what the cast carried.

## Consequences
- 18 more unit test files follow ADR 1249e: `plan-test-first-off`, `pr-checks`, `pre-existing-issues-rounds`, `pre-existing-issues`, `pull-request-actions-branch-held`, `pull-request-actions`, `pull-request-pairs`, `pull-request`, `push-refused`, `push-retry`, `rank`, `recipe-asked-by-kept`, `recipe-choice`, `recipe-guidance`, `recipe-label`, `red-tests`, `release-input` and `replay-kept-mutants`.
- Their one-event helpers that a file called many times became field helpers, as [ADR 1249m](1249m-a-test-file-may-share-the-fields-of-an-event.md) allows: release-input's `orderOf` and `releaseOf`, pull-request's `pushFields` and `bodyFields`, recipe-label's `labelApplied`, plan-test-first-off's `fromPlan`.

## Alternatives considered
- **Keep the cast, built on `recipeChosenBy.human`.** The test would still hold an event the schema refuses, which ADR 1249e allows only for the one field a test needs refused.
