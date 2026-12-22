# 2089b. A learning list counts the batches that cite a proposal with its own counter

Date: 2026-12-22 · Status: Accepted · Amends [0908b](0908b-a-lesson-is-proposed-at-a-threshold-its-caller-gives.md) (one counter for every caller: a learning list has its own) and [0908e](0908e-a-learning-list-offers-only-the-proposals-that-enough-batches-cite.md) (the check no longer counts through `proposeRule`)

## Context

`proposeRule` builds a rule from the candidates it counts, so each candidate carries the fields of a rule.
The check of a learning list needs only the number of batches, and filled a candidate's `because` with the proposal's text to get it, which reads as if the reason a rule exists were the rule itself.

## Decision

- `checkProposals` counts the distinct batches that cite a proposal and that count for it with a helper of its own, which takes batch ids and no rule fields (`distinctCounted`, `src/engine/learning-list.ts`).
- `proposeRule` stays the counter of `/brew-review`'s record.

## Consequences

- What a list offers and what it refuses are decided by the same numbers as before.
- A change to what `proposeRule` counts no longer changes what a learning list offers.
- An existing Brewery need change nothing: no configuration or stored event changes its form.

## Alternatives considered

- **Keep `proposeRule` and fill the rule fields with placeholders:** the reader takes a placeholder for a value that means something.
