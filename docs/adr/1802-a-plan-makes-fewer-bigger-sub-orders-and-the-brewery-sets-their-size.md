# 1802. A plan makes fewer, bigger sub-orders, and the Brewery sets their size

Date: 2026-12-12 · Status: Accepted · Amends [0234](0234-the-brewmaster-writes-a-plan-on-the-planner-alias-and-mash-runs-it.md) (the Brewmaster's size for a sub-order) and [0321](0321-mash-and-decoction-review-a-plan-through-the-plan-lenses-apart.md) (what the `plan/sizing` lens judges) · Amended by [2116](2116-a-plan-aims-at-the-brewery-s-sub-order-size-and-keeps-an-order-whole-up-to-its-most.md)

## Context
The Brewmaster cut a plan into sub-orders of "about 1,000 changed lines or one mechanism at most", and the sizing lens reported an entry past that or one that held two mechanisms.
Plans therefore cut by mechanism, far under the number: #1797's plan had 7 sub-orders of 300 to 900 lines, six of which change `src/brewers/attempt-plans.ts` and so run one after another; #321's plan was 6 sub-orders of 400 to 750 lines.
Each sub-order pays a batch's fixed steps (survey, plan reading, the pull request, its CI and review) and, in a chain, a wait for the one before it to merge. The fastest takes about 90 minutes, so a chain of six takes 9 to 11 hours before any wait for a merge, where three sub-orders of about 2 hours would take about 6.

## Decision
- **The Brewery sets the number.** `planning.subOrderLines` in foedrum.jsonc is the most changed lines a sub-order holds, a whole number of 1 or more, 1,500 when it is not set (`BreweryConfig`, `ServeSetup.subOrderLines`).
  It is read when serve starts, not at each tick.
- **The number reaches the prompts as an input.** The Brewmaster names `{ "name": "subOrderLines", "from": "sub-order-lines" }`; a step whose lenses review a plan gets the same input from the engine, as it gets `repositories` and `recipes` (`subOrderLinesInput`, `src/brewers/attempt-plan.ts`).
  Its text is `<number> changed lines`, the number with its thousands separated. No prompt or lens names a fixed number.
- **Related mechanisms that change the same files are one sub-order.** The Brewmaster splits by mechanism only where the parts can be built side by side, or where one passes the number; a small, clear order is still one sub-order.
- **The sizing lens follows.** An entry is too big past about the Brewery's number; two mechanisms are reported only when the two could be built side by side, not when they change the same files and would only chain; a chain of entries on the same files that together stay under the number is cut too fine, and the lens proposes the merge.
- **The schema stays uncapped.** `PlannedSubOrder.size.lines` has no limit; the lens and the person who reviews the plan judge it.

## Consequences
- A Brewery that sets nothing plans to 1,500 lines, so its plans hold fewer, bigger sub-orders than before; one that wants the old size sets `planning.subOrderLines` to 1000.
- A bigger sub-order is a bigger review: the sizing lens still judges the work a person reviews, not a raw count, and a sub-order a little past the number that is plainly one mechanism is no finding.
- The Brewmaster's file is version 13. A Brewery with its own `brewmaster.md` or `lenses/plan/sizing.md` keeps its own text and its own number, until it names the input.

## Alternatives considered
- **A fixed new number in the prompts.** The maintainer decided on 12 December that the Brewery sets it, so a Brewery tunes it to its own repositories and models without a Foedrum release.
- **A per-repository number.** One number is enough to start; a sub-order is in exactly one repository, so the setting could move there later.
- **Reading the number at each tick, as `concurrency` is.** A plan is made once per order, so a live count would change nothing a person sees.
