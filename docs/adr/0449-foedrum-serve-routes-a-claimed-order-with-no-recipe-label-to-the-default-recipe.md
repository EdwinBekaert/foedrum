# 0449. foedrum serve routes a claimed order with no recipe label to the default recipe

Date: 2026-11-30 · Status: Accepted · Amends [0232](0232-foedrum-mash-routes-an-issue-to-the-innkeeper-whose-question-the-answer-chooses-the-recipe-by.md) (`foedrum serve` routes a claimed order's Ordered batch with no recipe label to a recipe of type `mash`, where it waited; the model call ADR 0232 rejected was for every unlabelled issue anyone opened, and a claimed order is not one; the answer's choice records the recipe the Innkeeper suggested) and [0370](0370-foedrum-brew-runs-the-brewery-s-default-recipe-on-an-issue-with-no-recipe-label.md) (`foedrum serve` runs the Brewery's default recipe too, for a claimed order, where it did not change) and [0156](0156-a-claimed-order-is-routed-by-its-brewery-issue-s-recipe-label.md) (no label no longer waits for the routing deadline for a claimed order, whose batch goes to the default recipe; one label, two labels and an unknown recipe are as before) · Amended by [1208a](1208a-foedrum-pr-claims-an-open-pull-request-and-holds-its-batch-to-the-head-a-person-approved.md) and [1758](1758-limits-hold-answers-and-continued-stuck-orders-held-pushes-retry-ci-step-named-counts-live.md)

## Context
`foedrum serve` claims an issue only when a login in `users` added its intake label ([ADR 0359](0359-the-intake-takes-an-issue-only-when-someone-in-users-added-its-labels.md)), opens its Brewery issue and orders a batch.
It then routed that batch only by a `recipe:<name>` label on the Brewery issue ([ADR 0068](0068-the-intake-in-foedrum-serve-brewery-orders-and-routing-by-label.md), [ADR 0156](0156-a-claimed-order-is-routed-by-its-brewery-issue-s-recipe-label.md)).
The Brewery issue exists only after the claim, so a person could label it, or type `foedrum recipe`, only within the routing deadline, an hour, for every claimed issue; past it the batch was Stuck on routing (#1197).
`foedrum brew` already routes a batch with no label to the Brewery's default recipe ([ADR 0370](0370-foedrum-brew-runs-the-brewery-s-default-recipe-on-an-issue-with-no-recipe-label.md)), whose Innkeeper suggests a recipe and asks the person ([ADR 0232](0232-foedrum-mash-routes-an-issue-to-the-innkeeper-whose-question-the-answer-chooses-the-recipe-by.md)).
Serve did not, since ADR 0232 rejected a model call for every unlabelled issue anyone opened.

## Decision
- **`foedrum serve` routes an Ordered batch of a claimed order, whose Brewery issue its pass read with no recipe label, to the Brewery's default recipe**: `foedrum.jsonc`'s `defaultRecipe`, else `mash-in`.
  The route is the router's, `source: "router"`, with ADR 0370's reason, and labels nothing.
  The Innkeeper's question then waits for `foedrum answer`: the batch has left Ordered, so no routing deadline expires meanwhile.
- **Only a claimed order**: a Brewery issue a person opened themselves, with no claim behind it, a sub-order's batch, a batch whose Brewery issue is not recorded yet or not in the pass's listing, and a failed listing keep waiting for a label, as before.
  The reason ADR 0232 gave does not hold for a claimed order: a login in `users` added its intake label.
- **A recipe label on the Brewery issue still wins**, and two labels or a label naming a recipe the Brewery lacks are reported once, as before.
- **A recipe's `concurrency` holds the route** as it holds a label's (`routeHold`): the batch waits Ordered, is reported once and keeps its routing deadline.
  A touches limit is checked for a sub-order's start, never for a route, and stays so.
- **A default that cannot run keeps today's wait, and serve says why once**: the check `foedrum brew` runs before it orders (`defaultRefusal`: no recipe of that name, not of type `mash`, or fewer than two recipes for its question, ADR 0006) is the one serve passes to the intake, so a batch it holds is reported once as `batch <id> is not routed: <why>`.
- **The Brewery issue's status comment says whether the person agreed** once they answer: `Innkeeper suggested nip; you chose deep-brew` when they chose another recipe, `you chose the Innkeeper's nip` when they took the suggestion.
  The answer's `batch.recipe_chosen` records the recipe the question recommended in a new field, `suggested`, beside `askedBy`; a choice no question asked (`foedrum recipe`) has none, and the comment says nothing of the Innkeeper then.
  When the learning list (#908) comes, it will count a different choice as a sign of a wrong recipe; nothing reads `suggested` but the status comment yet.

Rejected: routing a person's own Brewery issue to the default too (a person who opened it can label it, and nobody asked the model about it); a flag on `foedrum.jsonc` to turn it off (a Brewery that wants the wait labels its issues, and none is asked for).

## Consequences
- A claimed order ends at the Innkeeper's question, one model call, where it waited for a label and then went Stuck on routing.
- The answer labels the Brewery issue with the recipe it chooses, as ADR 0232 says; a router's route labels nothing.
- `defaultRefusal` and the default's reason moved out of `src/cli/brew.ts` to `src/cli/serve-config.ts` and `src/engine/intake.ts`, which `brew` and `serve` both read.

## Migration
None until the first publish (M7): `suggested` is optional only because a `foedrum recipe` choice has no question to take it from; no event written before it is read by a second rule.
