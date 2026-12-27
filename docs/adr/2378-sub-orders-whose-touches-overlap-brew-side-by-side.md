# 2378. Sub-orders whose touches overlap brew side by side

Date: 2026-12-27 · Status: Accepted · Amends [0257](0257-sub-orders-whose-touches-overlap-never-brew-side-by-side.md) (the touches limit goes; `touches` stays on `order.decomposed` and in the fold) and [1806](1806-the-touches-limit-leaves-the-decision-records-folder-out-of-the-overlap.md) (no overlap is left to leave the records folder out of)

## Context

ADR 0257 holds a sub-order while one whose `touches` overlap it is Ordered or Brewing.
Plans name whole folders: 30 of the 42 plans read list all of `test/unit`. Almost any two sub-orders then overlap, and independent work waits in line.
What the limit saves is a merge conflict, which Foedrum already finds and sends back to be resolved for any two pull requests.

## Decision

- **The touches limit is removed.** A ready sub-order starts whatever paths it shares with one that is Ordered or Brewing. A recipe's `concurrency`, the open-order limit, the Brewery's `concurrency` and the blockers its plan or its issue names hold it as before.
- **A conflict between two sub-orders' pull requests** is resolved as one between any two pull requests.
- **The `held` notice for `touches` and its line in `foedrum status` go** with the limit.
- **`touches` stays** on `order.decomposed` and in the fold's `SubOrder`, so old logs replay. The plan comment, the check that the paths exist and the entries for a person (`.claude/`) still read it.

## Consequences

- Independent sub-orders no longer wait for each other because their plans name one folder.
- Two sub-orders that change the same lines conflict more often, and the later one spends a round on resolving it.
- Existing Brewery: nothing to change. Serve's next start reads the new rule, and a sub-order held only by its `touches` starts at the next pass with a free slot.

## Alternatives considered

- **Ask plans to name files, not folders:** a plan cannot know every file ahead, and one shared file would still hold independent work.
- **Leave test folders out of the overlap, as ADR 1806 did for the records folder:** the next broad folder would hold work again.
