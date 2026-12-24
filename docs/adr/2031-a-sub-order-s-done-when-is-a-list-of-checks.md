# 2031. A sub-order's done-when is a list of checks

Date: 2026-12-19 · Status: Accepted · Amends [0233](0233-a-plan-is-an-out-doc-whose-paths-the-engine-checks-shown-as-one-comment-per-order.md) (`doneWhen` is a list, not one line) · Amended by [2116](2116-a-plan-aims-at-the-brewery-s-sub-order-size-and-keeps-an-order-whole-up-to-its-most.md)

## Context
A sub-order's `doneWhen` was one line of at most 300 characters.
In the Brewery's store, every plan since 28 November: of 359 `doneWhen` lines the median was 237 characters, 36% were 250 or longer, and 4 were refused for length.
The long ones were not wordy: each was about 5 checks (2 to 10) squeezed into one clipped sentence.
One batch's plan went round six times as checks fell out of that sentence, the testability lens asking for more and the Brewmaster dropping earlier checks to make room.
Splitting a sub-order to make room costs a whole batch, so length alone should never cause a split.

## Decision
- **`doneWhen` is a list of checks.** Each check is one line of at most 200 characters; a longer one is refused with a line that asks for one check per entry, each short.
- **At least 1 check, and at most 10 unless the step sets another number.** A brewer step whose brewer writes a plan may set `doneWhenChecks`; more checks are refused with a line that says the sub-order is too big and to split it. The other lines of a plan keep their 300 characters.
- **A split is for too much work or too many checks, never for a long check.** The Brewmaster writes each check as its own entry and never drops an earlier one; the testability lens judges each check on its own and names a check that is gone since the last round as dropped; the sizing lens reads each check on its own and never asks for a split because a check is long.
- **The plan comment and the sub-order's issue show each check on its own line** under "Done when"; a single check stays beside it.
- **A plan stored with one `doneWhen` line reads as a list of that one check.** Plans already in the store and batches in flight keep reading, with no migration of the store; a brewer writing a plan must write the list.

## Consequences
- The plan comment can grow by a few lines per sub-order; it is still cut to GitHub's length after a whole sub-order.
- A Brewery with its own `brewmaster.md`, `stocktaker-walkthrough.md`, `lenses/plan/testability.md` or `lenses/plan/sizing.md` keeps its own text, which still asks for one line: its plans are refused until it writes the list.

## Alternatives considered
- **A higher limit on the one line.** The checks would still be squeezed into one sentence, and a long one would still be clipped.
- **A split when the checks do not fit the line.** Each split costs a batch of its own for no more work, and the plan rounds went on as checks were dropped.
- **Migrating the stored plans to the list.** Reading one stored line as one check needs no hand step, and no plan changes its meaning.
