# 1752. A step whose answer a person gives is no child of a parallel group

Date: 2026-12-10 · Status: Accepted · Amends [0168](0168-a-parallel-group-runs-its-lens-steps-side-by-side.md) (which steps may be children of a group), [0222](0222-a-recipe-s-brewer-step-may-be-interactive.md) (the refusal of a step a person answers in a group) and [0908a](0908a-a-learning-batch-lists-proposed-rules-and-guidance-changes-a-person-accepts-by-number.md) (where a step that chooses proposals may stand) · Amended by [1730](1730-a-check-of-a-bug-report-that-says-no-stops-with-its-evidence-and-a-person-closes-the-report-or-brews-it-anyway.md)

## Context
A step with `chooses` (the recipe, [ADR 0232](0232-foedrum-mash-routes-an-issue-to-the-innkeeper-whose-question-the-answer-chooses-the-recipe-by.md), or proposals, ADR 0908a) stops the batch with `needs_input`, and the person's answer goes on from that step.
A parallel group goes on only when every child has ended, and the latest attempt of a child that ended in `needs_input` has not.
After the answer the group therefore schedules nothing, and the batch stays brewing with nothing in flight.
The loader refused a child that is interactive, no Taster, or a Taster that writes commits, but named no rule for `chooses`: a choosing child was refused only as a side effect of its brewer's out doc schema, with a line that names neither `chooses` nor the stall.

## Decision
- **The loader refuses a child of a parallel group that has `chooses`**, with one line that names the step and says that a step whose answer a person gives cannot be a child of a group.
- The rule stands beside the interactive one in `ungrouped` and is checked before the Taster rules, so a choosing child gets this one line.
- The same step outside a group loads as before.

## Consequences
- A recipe that puts a choosing step in a group fails the load, where its batch would have stayed brewing for good.
- No shipped recipe has such a step, so no Brewery has anything to change.

## Alternatives considered
- **Let the group settle on a step that waited for an answer.** The answer is the step's next attempt, and the group would have to know which children ask a person; the refusal keeps a group a set of headless Tasters.
