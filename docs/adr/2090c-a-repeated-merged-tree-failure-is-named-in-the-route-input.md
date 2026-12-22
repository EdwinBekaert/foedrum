# 2090c. A repeated merged-tree failure is named in the route input

Date: 2026-12-22 · Status: Accepted · Amends [2057](2057-a-round-with-nothing-left-to-write-goes-on-to-the-checks.md) (the route input of a merged-tree check that failed a second time says so)

## Context
A second failure of the same check on the same head and base tip gives no finding.
The Cellarman was not told that the check had failed before, so he could answer `not-this-changes` again, and the batch stopped as if a brewer had made a mistake.

## Decision
- When the same check failed before on the same head and base tip, the route input of the merged-tree check says so, that it gives no finding, and that a `done` with no commit stops the batch.
- A failure of another check there, or of the same check on another head or base tip, adds nothing to the input.

## Consequences
- The finding and the stop are decided as before: only the text the Cellarman reads changes.
- An existing Brewery changes nothing.
