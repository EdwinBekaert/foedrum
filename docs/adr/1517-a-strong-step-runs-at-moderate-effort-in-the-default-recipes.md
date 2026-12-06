# 1517. A strong step runs at moderate effort in the default recipes

Date: 2026-12-06 · Status: Accepted · Amends [0234](0234-the-brewmaster-writes-a-plan-on-the-planner-alias-and-mash-runs-it.md) (the Brewmaster's plan runs at `moderate`, not `high`) and [0397](0397-recipe-steps-name-a-model-level-and-an-effort-of-foedrum-s-own-which-models-jsonc-translates-for-the-agent.md) (its "no brewer changes how hard it thinks" no longer holds for the Brewmaster's steps)

## Context
The Brewmaster ran at model level `strong` (opus) with effort `larger` (high) in both its steps, `plan` and `lauter`, in `defaults/recipes/mash.jsonc` and `defaults/recipes/deep-mash.jsonc`, as ADR 0234 chose for a plan every later step builds on.
Every other `strong` step of the default recipes already runs at `moderate`: Deep-brew's `taste`, and the `coverage` and `security` plan Tasters.
The maintainer's rule is that a `strong` step runs at `moderate`: today's `strong` model needs no more effort.

## Decision
- **A `strong` step of a default recipe runs at effort `moderate` (medium).**
  Mash's and Deep-mash's `plan` and `lauter` steps, the Brewmaster's, change from `larger` to `moderate`; no other default `strong` step changes.
- The levels test pins every default brewer step's `claude` model and effort, and walks every step of every default recipe: a `strong` one at another effort than `moderate` fails it (`test/unit/levels-and-efforts.test.ts`).

## Consequences
- A plan and a lauter session cost less per turn on the same model; ADR 0234's reason for `high`, that a plan read wrong costs every sub-order, is now left to the plan lenses that review it before a person signs it off.
- A Brewery's own recipe, or its `models.jsonc`, may still give a step another effort.

## Existing Brewery
Nothing by hand: serve reads the recipes at its start, so the change reaches plans after the next serve start. A Brewery's own copy of `mash.jsonc` or `deep-mash.jsonc` keeps the effort it names.

## Alternatives considered
- **Keep `larger` for the plan alone, as the step every sub-order builds on:** the maintainer's rule holds for every `strong` step, and the plan lenses on `strong` already review the plan at `moderate`.
