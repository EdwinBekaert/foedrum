# 1806. The touches limit leaves the decision records folder out of the overlap

Date: 2026-12-12 · Status: Accepted · Amends [0257](0257-sub-orders-whose-touches-overlap-never-brew-side-by-side.md) (what an overlap is) · Amended by [2378](2378-sub-orders-whose-touches-overlap-brew-side-by-side.md)

## Context
The touches limit holds a sub-order while one whose `touches` overlap it is Ordered or Brewing (ADR 0257).
A plan that names the folder `docs/adr` overlaps every sub-order that writes a decision record, though since [ADR 1455](1455-a-new-adr-takes-the-number-of-the-issue-it-closes.md) each sub-order writes its records under its own id, and `npm run check` refuses two files with one id.
On 12 December a sub-order of #1797 waited hours for one of #1798 whose plan named `docs/adr`; the only path they shared was the first one's new record.

## Decision
- **`docs/adr` and every path under it are left out of the overlap**, on both sides, compared without case as every touches path is. Two sub-orders whose only shared touch is there start side by side.

## Consequences
- Two sub-orders that write records still never write one file: their ids differ by ADR 1455, and a clash fails `npm run check` as before.
- A sub-order that changes an existing record in place is not held by this limit; records are changed by a new record, not in place, so none should.
- Existing Brewery: nothing to change. Serve's next start reads the new rule, and a sub-order held only by the records folder starts at its next pass.
