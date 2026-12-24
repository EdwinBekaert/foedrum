# 2116. A plan aims at the Brewery's sub-order size, keeps an order whole up to its most, and the Innkeeper, sizing lens and Gauger follow

Date: 2026-12-22 · Status: Accepted · Amends [1802](1802-a-plan-makes-fewer-bigger-sub-orders-and-the-brewery-sets-their-size.md) (`planning.subOrderLines` is the aim, not the most, and what the sizing lens reports), [2031](2031-a-sub-order-s-done-when-is-a-list-of-checks.md) (a `doneWhen` has no most of 10 unless its step sets one, only a ceiling of 50), and [0375](0375-every-recipe-offered-as-a-choice-carries-guidance-the-models-that-choose-read.md) (the Innkeeper suggests a plan for an order past the most, so size decides that one choice) · Amended by [2120](2120-the-sizing-lens-asks-for-no-merge-of-pieces-near-the-aim-when-the-work-is-past-the-most.md)

## Context
`planning.subOrderLines` reached the Brewmaster and the stocktake walk-through as a ceiling, and nothing set an aim or a most; splitting by mechanism "where the parts can be built side by side" let a plan cut almost anywhere.
Plans also guessed low: over 88 built pieces, the real changed lines came out about 1.8 times the planned lines.
The Innkeeper had no size at all, and its rule for an order that mixes work a test can show with work none can sent most grouped issues to a plan, a few doc lines or a reworded comment included.
The sizing lens reported two mechanisms that could be built side by side as `major`, and a `doneWhen` held at most 10 checks unless a recipe step set `doneWhenChecks`, which no shipped recipe did: a grouped order of about 1,820 lines with 28 items needed about 32 checks.
Three grouped orders of 1,060 to 1,990 lines were planned as 8, 7 and 5 sub-orders, each carrying about an hour of fixed batch cost.

## Decision
- **Two Brewery settings.** `planning.subOrderLines` is the size a plan aims each sub-order at when it splits, 1,500 when it is not set.
  `planning.subOrderMostLines` is the most changed lines a sub-order holds, 2,500 when it is not set.
  The Brewery's configuration refuses a most below the aim, each read with its default, so an aim alone past 2,500 is refused too.
  Both count changed lines the way an issue is sized: the code, its tests, its docs and the review rounds after it.
- **The most reaches the prompts as an input.** `"from": "sub-order-most-lines"` carries it as `<number> changed lines`, the same way `"sub-order-lines"` carries the aim; serve reads both when it starts, and a step whose lenses review a plan gets both from the engine.
- **The Brewmaster keeps an order whole up to the most.** The work of an order in one repository that fits under the most is one sub-order, and an order across repositories has one in each, run with the strongest recipe any part of it needs, however many mechanisms it holds.
  It splits only past the most, into sub-orders near the aim, or where a part truly needs another way of building: a change under `.claude/`, or work no test can show that is bigger than the order's own change.
  It estimates the real lines, tests, docs and review rounds included, knowing plans have run about 1.8 times low.
  The stocktake walk-through follows the same rule for the orders it files.
- **No built-in `doneWhen` cap of 10.** A plan's `doneWhen` has no working most unless a recipe step sets `doneWhenChecks`, which still refuses more than its number; many checks are no reason to split.
  A ceiling of 50 checks holds for every plan, and the recipe loader refuses a step's `doneWhenChecks` past it: the body of the sub-issue GitHub opens for a sub-order takes at most 65,536 characters, and 50 checks of 200 characters still fit when escaping makes each up to five times longer.
- **The sizing lens** reports a sub-order past the most as `major`, and two or more entries in one repository that together fit under the most as cut too fine, also `major`, proposing the merge.
  A sub-order that holds several mechanisms is no finding while it stays under the most.
- **The Innkeeper reads both numbers.** It suggests a mash recipe for size only when an order is past the most: a recipe still follows what a change can reach, and size decides only whether an order needs a plan.
  It suggests one for the way of building only when the order changes a file under `.claude/`, or when its work no test can show (rewording existing comments or docs) is bigger than its own change; doc lines, a reworded comment or moved tests that go with the change stay part of the build.

## Consequences
- A Brewery that sets nothing keeps grouped orders up to about 2,500 changed lines in one batch, so fewer orders go through a plan and plans hold fewer, bigger sub-orders.
- A bigger sub-order is a bigger review, and a `doneWhen` may list many checks; a Brewery that wants a cap sets `doneWhenChecks` on its plan steps, or a lower `planning.subOrderMostLines`.
- A Brewery that set `planning.subOrderLines` above 2,500 is refused until it also sets `planning.subOrderMostLines` at or above it.
- The Brewmaster's file is version 17, the walk-through's 4 and the Innkeeper's 17.
  A Brewery with its own `brewmaster.md`, `stocktaker-walkthrough.md`, `innkeeper.md` or `lenses/plan/sizing.md` keeps its own text until it names the new input and the rules by hand; its plans are no longer capped at 10 checks either way.
- The proof is on the three grouped orders that were paused: after the merge and the next serve restart they go back through the Innkeeper, and their plans or builds are compared with the 8, 7 and 5 sub-orders they got before.

## Alternatives considered
- **One number that is both aim and most.** A plan then either splits an order that would fit one batch, or cuts its pieces at the most and leaves no room for the plans' low guesses.
- **A higher built-in `doneWhen` cap.** The number of checks follows the work; a cap only forces splits the size rule does not ask for, and a recipe can still set one.
- **Keeping the mixed-order rule and sizing the orders it sends to a plan.** The plan would still cost a mash batch for every grouped order with a few doc lines, which is the cost this record removes.
