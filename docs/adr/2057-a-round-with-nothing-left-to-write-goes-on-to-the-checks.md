# 2057. A round with nothing left to write goes on to the checks

Date: 2026-12-20 · Status: Accepted · Amends [1798g](1798g-a-gauger-or-cellarman-round-that-commits-nothing-ends-done.md) (a failing quick check after a round with no commit no longer stops it), [1415](1415-a-cellarman-round-with-no-commit-goes-on-after-a-gauger-round-that-committed-and-after-a-failure-he-judged-not-in-the-code.md) (a failing merged-tree check is answered as a failing check is) and [0514](0514-a-round-that-commits-nothing-skips-the-steps-that-already-checked-its-tree.md) (one Gauger round passes its red proof over) · Amended by [2090c](2090c-a-repeated-merged-tree-failure-is-named-in-the-route-input.md)

## Context

Batches stopped for a person although their work was complete: the round that followed had nothing to write.
The Gauger had changed only tests that pass on the built code, the red proof refused them, and his next round ended `unchanged`.
A Cellarman round a failing merged-tree check sent back had no finding, so no disposition could answer it.
A round that may commit nothing stopped on a check before its end that was not of its making.

## Decision

A Cellarman round a failing merged-tree check sent back carries one finding about the change as a whole, for the first failure of that check on the merged tree of that head and base tip.
`not-this-changes` alone answers it with no commit.
The check's rerun is the recipe's own checks: the round starts on a merge of the base, so they run on the merged tree, and the push gives the pull request a new head.
A second failure of the same check on the same head and tip gives no finding, so a `done` with no commit stops.

A round that may commit nothing and commits nothing ends `succeeded` when a check before its end fails, with that reading.
The batch's check step judges the tree, unless it already passed on that commit.

A Gauger round that ends `unchanged` passes its red proof over, recorded as `step.skipped`, and the batch goes on after it, when the red proof's failure sent the round back and the Cellarman's step has succeeded.
The Cellarman's step is the one a later check's failure goes back to.
A success from before a rewind to that step or an earlier one does not count.

The red proof's own refusal does not go on under the same condition.
It refuses for several reasons, new tests that check nothing among them, and the Gauger's round is what can tell those from tests of behaviour already built.

## Consequences

An existing Brewery changes nothing: this is engine behaviour only, and older events replay as they did.
A batch already Stuck on such a Gauger round goes on after a `retry` that ends `unchanged` again.
A Gauger round that had nothing to change costs one brewer session before the batch goes on.
