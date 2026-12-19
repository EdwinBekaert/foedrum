# 2031. A done-when that does not fit its line splits the sub-order

Date: 2026-12-19 · Status: Accepted · Amends [1802](1802-a-plan-makes-fewer-bigger-sub-orders-and-the-brewery-sets-their-size.md) (checks that do not fit also split a sub-order, and such a chain is not cut too fine)

## Context
A sub-order's `doneWhen` is one line of at most 300 characters, so the plan comment stays within GitHub's length.
Nothing in the planning loop said what to do when the checks did not fit: the testability lens asked for more in the same line, and the Brewmaster made room by dropping earlier checks.
One batch's plan went round six times that way, until a person asked for the split.

## Decision
- **Checks that do not fit mean a split.** The testability lens asks for it and says which checks go to which part, and the Brewmaster makes it rather than drop an earlier check, even where size and files would keep the sub-order whole.
- **A dropped check is named as one.** The lens asks for a split, not for the check to be added back.
- **The sizing lens reports no cut too fine** for a chain whose checks would not fit one `doneWhen`, so the two lenses do not send the plan back and forth.
- **The refusal of a longer `doneWhen` names the split.** The other lines of a plan keep the length alone.
- **The limit stays at 300 characters.**

## Consequences
- A plan can hold a chain of sub-orders on the same files that together stay under the Brewery's number, each a batch of its own.
- A Brewery with its own `brewmaster.md`, `lenses/plan/testability.md` or `lenses/plan/sizing.md` keeps its own text.

## Alternatives considered
- **A higher limit.** The lens could go on asking for more in one line, and a sub-order that needs more than 300 characters to say when it is done is usually two.
