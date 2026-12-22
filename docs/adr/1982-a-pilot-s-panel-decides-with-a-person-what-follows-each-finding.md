# 1982. A pilot's panel decides with a person what follows each finding

Date: 2026-12-22 · Status: Accepted · Amends [0285](0285-an-approved-plan-becomes-brewery-sub-issues-through-the-ledger.md) (a panel's orders become sub-issues with no approval of a plan), [1981b](1981b-a-pilot-batch-commits-its-findings-to-a-brewery-branch-of-its-own.md) (the findings written are each point's latest over every trial, with the orders filed) and [1981d](1981d-the-pilot-batch-recipe-researches-an-approved-scope-read-only.md) (`pilot-batch` has a fourth step, `panel`, whose brewer is given none of a repository's `tools` either)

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
They are listed beside the order's earlier sub-orders, which a later panel's breakdown therefore keeps.
Only then does the batch go on: back to `trial` along the step's route `onSendBack` when points were sent back, else to `log`.

`onSendBack` is `{ "goto", "maxRounds" }`, the one route of a panel's step, required there and refused on every other.
`pilot-batch` sets `maxRounds` to 2, counted per pass as a failed check's rounds are.
Past it the batch is Stuck, with its orders filed all the same.
The trial that runs again reads, as its route input, the points and the out doc the panel wrote.

`log` writes each point's latest finding over every trial of the run, and lists the orders its panels filed.

## Consequences

A pilot now needs a person at a terminal: under `foedrum serve`, and in a `brew` without a terminal, the batch waits Stuck at `panel` as any interactive step does.
A Brewery that wants a pilot with no panel names its own `pilot-batch` without the step.
A Brewery already in use need change no file.
A pilot's order that has filed orders ends as any order with sub-orders does, and none of them starts before a person refines it.
