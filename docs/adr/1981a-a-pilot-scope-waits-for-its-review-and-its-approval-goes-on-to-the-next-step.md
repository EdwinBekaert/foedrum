# 1981a. A pilot scope waits for its review and its approval goes on to the next step

Date: 2026-12-19 · Status: Accepted · Amends [0281](0281-foedrum-approve-signs-off-a-plan-by-its-hash-and-puts-the-batch-on-tap.md) (an approval of a pilot's scope does not put the batch on tap)

## Context

A pilot (#1981) scopes an order as numbered points, each with the tokens it may take, and a person signs that scope off before a trial brews it.
A plan's review is the nearest stop, but its approval ends the recipe, and a human gate shows nothing and records the digest of an empty output.

## Decision

A brewer's out doc schema `pilotScope` holds the points, each with its number, text and token hint.
A step that succeeds with one leaves the batch Stuck as `plan_review`, offering approve, retry, recipe and cancel.
There is no lauter: a scope is approved or written again.
The approval records the digest of the whole scope and goes on to the recipe's next step, as a gate's does.
It is no plan's approval: no surface says a plan was approved, and no sub-order follows from it.
The status comment, `foedrum status` and `foedrum stuck` show every point whole, as plain text, each field read for a secret on its own.
A recipe with a `pilotScope` step is not offered for a plan's sub-orders; a step that chooses a recipe for an order is still offered it.

The engine tells a scope from a plan by the stored output, so no event and no stuck reason changes.

## Consequences

A point or a token hint that looks like a secret shows as left out, while the approval still signs off the stored text, which the next step reads.
A person who sees that line retries the scope when they need to read every word before they approve.
A character that shows as nothing or reorders its line is refused in a point and its hint, so what a person approves is what they see.
