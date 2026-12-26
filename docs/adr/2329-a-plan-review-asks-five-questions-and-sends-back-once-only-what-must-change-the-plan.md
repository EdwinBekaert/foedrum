# 2329. A plan review asks five questions, and sends back once only what must change the plan

Date: 2026-12-26 · Status: Accepted · Amends [0321](0321-mash-and-decoction-review-a-plan-through-the-plan-lenses-apart.md) (five plan lenses, not seven: `plan/naive-reader` and `plan/recipe-fit` go), [0547](0547-a-taster-that-approves-with-only-minor-findings-the-change-introduced-goes-on-with-no-round.md) (a plan's minor findings never go back, not even with a round), [0357](0357-after-a-round-back-a-group-runs-again-only-its-every-round-children-and-those-with-findings.md) (which plan lenses run again, and what the later round reviews), [0192](0192-a-findings-route-that-runs-out-of-rounds-goes-stuck-with-the-open-findings.md) (a plan whose round is used up goes to its review, not Stuck), [0290](0290-a-sub-order-s-brewers-read-its-plan-entry-from-the-parent-s-recorded-plan.md) (a sub-order's brewers also read the rest of the plan and the review's notes), [2116](2116-a-plan-aims-at-the-brewery-s-sub-order-size-and-keeps-an-order-whole-up-to-its-most.md) and [2120](2120-the-sizing-lens-asks-for-no-merge-of-pieces-near-the-aim-when-the-work-is-past-the-most.md) (the sizing lens judges where the work is cut, not its lines), [2031](2031-a-sub-order-s-done-when-is-a-list-of-checks.md) (a sub-order has a few checks, and no reviewer looks for a dropped one), [0349](0349-a-group-s-round-back-carries-every-finding-of-the-round.md) and [0354](0354-every-finding-of-a-taster-goes-back-along-one-on-findings-route.md) (a round back to a planner carries the major findings only), [0318](0318-a-plan-lens-s-findings-go-back-to-the-plan-step-and-the-plan-comment-lists-the-review-notes-left.md) (the routed planner reads the major findings, and the Review lists the notes of the whole review), [0323](0323-a-seeded-plan-measures-the-plan-lenses-apart-and-together-after-the-merge.md) (the seeded plan has a mistake for each of five lenses), [2178](2178-the-recipe-is-chosen-by-what-breaks-if-the-change-is-wrong-not-by-where-its-code-sits.md) (no lens judges a sub-order's recipe) and [0059](0059-attempt-plans-from-the-brewer-of-the-step.md) (a batch whose recipe lost a plan lens step goes on)

## Context
A plan review made plans grow.
The order of #2320 went from 3 sub-orders of 4,500 lines to 15 of 20,800, over 9 plans, 46 attempts and 28 million tokens; the order for this change went from 3 of 5,800 lines to 5 of 8,000 in two rounds.
Three rules worked together:
- Seven lenses each found something, and every finding of a round went back, minor ones too, so the planner answered each with one more check or sub-order.
- The planner listed every check, and testability reported one that a later plan dropped, so a plan could only grow.
- A corrected plan was reviewed afresh, so each round found new things in the text the last one added.

Most of those findings were details the Gauger works out from the code when a sub-order is built, with the real files open.
A person who approves the plan then read a longer plan, not a better one.
The brewers of a sub-order, meanwhile, read their own entry alone and could not see what the others build.

## Decision
- **Five plan lenses, one question each:** coverage, sizing, testability, order and overlap, security.
  `deep-mash` runs all five, `mash` coverage and sizing.
  Coverage also asks what was forgotten, which the naive reader asked, and reads the code for a place the change must reach that the order does not name.
  A person sees each sub-order's recipe when approving the plan, which recipe fit judged.
- **Sizing judges the cut.** It reports sub-orders that only make sense together, or one that holds nearly everything when the order is past `planning.subOrderMostLines`.
  It counts no lines against a least or a most.
  The planner keeps aiming at `planning.subOrderLines` and `planning.subOrderMostLines` ([ADR 2116](2116-a-plan-aims-at-the-brewery-s-sub-order-size-and-keeps-an-order-whole-up-to-its-most.md)), and an order under the most stays one sub-order.
- **A finding on a plan is `major` only when the plan itself must change:** a sub-order is missing or not asked for, cut wrong, in the wrong order, cannot be tested, or lets outside input in with nothing said about how it is held.
  Missing names, files, wording and edge cases are never `major`.
- **Only major findings go to the planner.** The route input of a planner lists the major findings of the round, from the record, not a Taster's out doc, and the notes are what is cut first when a round has more findings than its event keeps.
  The planner's answers are paired with the findings it was given, in one place, for everything that says how a finding ended.
  Every other finding is a note: it stays in the plan comment's Review, and reaches the brewers of the sub-order whose id starts its `why`.
  A note that starts with no id is shown to the person only.
- **One correction round.** Only the lenses that asked for changes run again; one that approved keeps its approval and its notes.
  A lens that runs again gets its own major findings with what was done with each, checks whether they are fixed, and raises no new one.
- **What is still open then does not block.** The plan goes to its review by a person, with the open findings listed.
  A person's `retry` there starts a full review, with a correction round of its own.
  This holds in a recipe that ends at that review; one that builds after its plan lenses goes Stuck when the rounds run out, as before, since nobody would see the findings.
- **A plan lens step that left the recipe leaves its group.** A batch in flight goes on with the lenses left, as it does when a Brewery turns the lens off ([ADR 2269a](2269a-a-brewery-can-turn-off-a-recipe-brewer-or-lens-in-foedrum-jsonc.md)), instead of going Stuck on a divergence.
  Only a step that ran side by side with a plan lens still in the group counts, which the fold reads from the order the attempts were scheduled in: any other step renamed or removed stops the batch, as before.
  An answer to the findings stop of a lost lens is refused and names `foedrum retry`, which goes on without it.
- **The planner writes less.** A sub-order has a few checks that say what must work, and may say what it `takes` from others and what it `handsOn`, two optional lines of the plan.
  Before it hands the plan over, the planner asks itself the questions of its recipe's plan lenses, which the engine gives it from the lens files (`plan-lenses`), so no copy in its prompt grows old.
  Of a plan it corrects, it asks them only about what it changed and what depends on that.
- **A plan that outgrows its order asks.** Past twice the size the order states, or twice the batch's first plan (`first-plan-lines`), the planner asks what to cut, with the biggest sub-orders and what leaving each out would mean.
  It never cuts on its own, and an answer to go on at a size is final for the batch.
- **A sub-order's brewers read the whole plan.** Every brewer that reads `plan-entry` also gets the other sub-orders (`restOfPlan`) and the notes on its own (`planNotes`), from the engine, as inputs of their own.
  They are background and never scope: the acceptance lens keeps judging against the entry alone.
  A model wrote both, so they get the entry's escaping and secret check, and each is held to 64 KiB.

## Consequences
- A plan has at most two versions before a person reads it, and `deep-mash` at most ten reviews where it had twenty-one.
- A person may get a plan with open findings, which was Stuck before; the Review lists them, and `foedrum lauter`, `retry` and `approve` are the ways on.
- A mistake in a correction that no lens had reported is not looked for in that round; the person's review and the tasting of each sub-order are what is left to find it.
- A detail no reviewer sends back can still be missed when the sub-order is built, though its brewers now read the note.
- Every brewer of a sub-order reads more input.
- `foedrum lenses` reads the answers to a plan round from before this change as answers to its major findings, so a note that such a round's planner fixed may count as open.
- The numbers a plan's length was judged by are gone from the lenses, so whether plans stay near the aim is the planner's alone.

**Migration**, by hand in an existing Brewery:
- A recipe of its own that names `plan/naive-reader` or `plan/recipe-fit` no longer loads: take the step out, or add a lens file of that name to `lenses/plan/`.
- A `turnedOff.lenses` that names either: take the name out.
- Its own copy of the Brewmaster, the Taster, a plan lens, `mash` or `deep-mash` keeps the old rules until the change is copied into it.
- A batch in flight goes on without the lenses that left.

## Alternatives considered
- **Keep seven lenses and only stop minor findings:** cheaper to change, but the naive reader's question is coverage's, and a wrong recipe is one line a person sees at the approval.
- **Two correction rounds:** the second round is where the plans of #2320 grew; a person reads what is left faster than a round costs.
- **Stay Stuck on open findings:** a `mash` batch waits for a person either way, and a second stop before the review only adds a `skip`.
- **A most on the lines or sub-orders of a plan:** it would cut work the order asks for; asking keeps that choice with a person.
- **The rest of the plan inside the entry:** one input less, but the acceptance lens and the Gauger read the entry as scope.
- **The notes in the sub-issue's body:** the body is the order, so a note there would be scope.
