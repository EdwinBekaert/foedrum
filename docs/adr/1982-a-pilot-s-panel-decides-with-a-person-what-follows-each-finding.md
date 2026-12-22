# 1982. A pilot's panel decides with a person what follows each finding

Date: 2026-12-22 · Status: Accepted · Amends [0128](0128-an-attempt-a-route-schedules-gets-what-sent-it-back.md) (a panel's points and out doc are one more kind of route input), [0369](0369-a-recipe-s-routes-count-their-rounds-per-run-an-open-pull-request-s-over-the-batch-s-life.md) (an `onSendBack` route counts its rounds per run too), [0461](0461-an-on-fail-route-counts-its-rounds-per-pass-and-a-conflict-at-a-check-step-s-base-merge-goes-back-along-it.md) (an `onSendBack` route counts per pass too, and a round it sends begins a pass as another later step's route does), [0480](0480-a-person-s-retry-or-answer-of-a-routed-attempt-carries-its-route-in-a-pass-s-rounds.md) (a person's retry or answer of a round `onSendBack` sent counts with it as one round), [0285](0285-an-approved-plan-becomes-brewery-sub-issues-through-the-ledger.md) (a panel's orders become sub-issues with no approval of a plan), [0290](0290-a-sub-order-s-brewers-read-its-plan-entry-from-the-parent-s-recorded-plan.md) (the plan entry a sub-order's brewers read may be a panel's, which no approval signed off), [0371](0371-a-sub-order-the-approved-plan-marks-test-first-off-brews-without-its-recipe-s-test-first-steps.md) (a panel's entry turns test-first off too), [1455](1455-a-new-adr-takes-the-number-of-the-issue-it-closes.md) (a panel's order takes its ADR letter past the sub-orders its order already has), [1981b](1981b-a-pilot-batch-commits-its-findings-to-a-brewery-branch-of-its-own.md) (the findings written are each point's latest over every trial since the trial last ran anew, with the orders filed) and [1981d](1981d-the-pilot-batch-recipe-researches-an-approved-scope-read-only.md) (`pilot-batch` has a fourth step, `panel`, whose brewer is given none of a repository's `tools` either)

## Context

A pilot (#1981) wrote its trial's findings to the Brewery and ended.
Nothing went over them with a person, and nothing turned one into an order.
A route back belonged to a check, a blocked brewer, a Taster, Brett or the pull request, never to what a person said in a session.

## Decision

`pilot-batch` runs `formulate`, `trial`, `panel` and `log`.
`panel` is an interactive step of the read-only brewer `panelist` (out doc schema `pilotPanel`), which goes through the findings with a person and ends with one answer.

One answer may mix three outcomes, each for points of the approved scope:

- `scaleUp`: a point to act on, with the order it becomes, held to the rules of a plan's sub-orders.
- `moreTrials`: points the trial goes on with.
- `rebrew`: points the trial tries again, each with what was missed or could be better.

A point in none of them is left.
A point named twice, a point outside the scope, and more orders than the batch's order has room for refuse the out doc; an order that is itself a sub-order has room for none.

The orders are filed first, as Brewery sub-issues held for a person to refine (`foedrum:sub-order` and `needs-refinement`, no recipe label), through the ledger.
An entry under `.claude/` is a person's and opens with no label, as a plan's does.
They are listed beside the order's earlier sub-orders, which a later panel's breakdown therefore keeps.
The new ADR id a sub-issue names counts its place after those earlier sub-orders.
A sub-order's batch reads its entry from the panel's recorded answer as from an approved plan: as `plan-entry`, for `testFirst: false` and for its title on a sibling's pull request.
Only then does the batch go on: back to `trial` along the step's route `onSendBack` when points were sent back, else to `log`.

`onSendBack` is `{ "goto", "maxRounds" }`, the one route of a panel's step, required there and refused on every other.
`pilot-batch` sets `maxRounds` to 2, counted per pass as a failed check's rounds are.
Past it the batch is Stuck, with its orders filed all the same.
The trial that runs again reads, as its route input, the points and the out doc the panel wrote.

`log` writes each point's latest finding over every trial since the trial last ran anew, and lists the orders the batch's panels filed.
The trial runs anew at its first attempt after a recipe choice or a rewind, unless a panel sent it back; a rewind that runs no trial again keeps the findings from before it.

## Consequences

A pilot now needs a person at a terminal: under `foedrum serve`, and in a `brew` without a terminal, the batch waits Stuck at `panel` as any interactive step does.
A Brewery that wants a pilot with no panel names its own `pilot-batch` without the step.
A Brewery already in use need change no file.
A pilot's order that has filed orders ends as any order with sub-orders does, and none of them starts before a person refines it.
