# 2378. Sub-orders whose touches overlap brew side by side

Date: 2026-12-27 · Status: Accepted · Supersedes [0257](0257-sub-orders-whose-touches-overlap-never-brew-side-by-side.md) (the touches limit goes) and [1806](1806-the-touches-limit-leaves-the-decision-records-folder-out-of-the-overlap.md) (no overlap is left to leave the records folder out of) · Amends [2329](2329-a-plan-review-asks-five-questions-and-sends-back-once-only-what-must-change-the-plan.md) (what order and overlap asks) and [0323](0323-a-seeded-plan-measures-the-plan-lenses-apart-and-together-after-the-merge.md) (the seeded plan's mistake for that lens, and its other entries' waits)

## Context

ADR 0257 holds a sub-order while one whose `touches` overlap it is Ordered or Brewing.
Plans name whole folders: 30 of the 42 plans read list all of `test/unit`. Almost any two sub-orders then overlap, and independent work waits in line.
What the limit saves is a merge conflict, which Foedrum already finds and sends back to be resolved for any two pull requests.
The plan lens order and overlap asked for the same wait another way: a dependency between two entries that touch the same file, which holds the second until the first merged.

## Decision

- **This record replaces ADR 0257: the touches limit is removed.** A ready sub-order starts whatever paths it shares with one that is Ordered or Brewing. A recipe's `concurrency`, the open-order limit, the Brewery's `concurrency` and the blockers its plan or its issue names hold it as before.
- **A conflict between two sub-orders' pull requests** is resolved as one between any two pull requests.
- **The `held` notice for `touches` and its line in `foedrum status` go** with the limit.
- **`touches` stays** on `order.decomposed` and in the fold's `SubOrder`, so old logs replay. The plan comment, the check that the paths exist and the entries for a person (`.claude/`) still read it.
- **A plan has a dependency only where one entry needs the other's code or result**, never because two touch the same file or folder. The lens order and overlap reports a needed dependency left out and one with no need behind it, and no longer two entries on one file. The Brewmaster's prompt says the same, and the other plan lenses no longer name shared files as that lens's question.
  An entry whose `doneWhen` holds over files its siblings change still waits for them, since it needs their result.
- **The seeded plan's mistake for that lens** is a dependency left out, and its other entries wait only for what they use.

## Consequences

- Independent sub-orders no longer wait for each other because their plans name one folder.
- Two sub-orders that change the same lines conflict more often, and the later one spends a round on resolving it.
- Existing Brewery: nothing to change. Serve's next start reads the new rule, and a sub-order held only by its `touches` starts at the next pass with a free slot. A dependency an approved plan already recorded stays; removing the "blocked by" link on GitHub lets that sub-order start. A Brewery's own copy of the Brewmaster or a plan lens keeps the old rule until the change is copied into it.
- The changed prompt and lens texts are not measured yet, and the seeded plan's earlier numbers for order and overlap do not compare with later ones.

## Alternatives considered

- **Ask plans to name files, not folders:** a plan cannot know every file ahead, and one shared file would still hold independent work.
- **Leave test folders out of the overlap, as ADR 1806 did for the records folder:** the next broad folder would hold work again.
