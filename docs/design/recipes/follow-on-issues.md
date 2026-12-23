# Follow-on issues

What a batch left to do becomes an issue on the repository it is in, once every pull request of the batch merged ([ADR 0840](../../adr/0840-an-unmet-item-and-a-missing-capability-become-follow-on-issues-on-the-target-repository.md)).
No follow-on gets a recipe label, so none is brewed until a person labels it.

## What is filed

- **An unmet item of the order:** a Taster's finding with `unmet`, `part` or `missing`, which the [acceptance lens](../../../defaults/lenses/diff/acceptance.md) asks for.
  The latest review of its step says what still stands, less what a disposition marked `fixed` or `dismissed`.
  An item of an earlier review that no later one raised again stands only when it was marked `pre-existing`: otherwise the later review found it done.
  Two reviews raise the same item when their findings are at the same place, or, with no file, say the same, by the same lens.
  Ten at most per step.
- **A missing capability:** an entry of an out doc's `missing` list ([the out doc contract](out-doc.md)), whatever the attempt's status.
  One per capability and repository, as first reported, ten at most per batch.

## The issue

It opens in the repository of the worktree the attempt that said it ran in, with the label `foedrum:follow-on`, made first.
A resumed attempt makes no worktree of its own and ran in that of the session it continues (`ranIn`, `src/engine/ran-in.ts`), so its items, capabilities and summary count as any other's.
It takes the milestone of the target issue the batch's order came from, a sub-order's from the issue its order was split from, and none when that issue has none, was deleted or is in another repository, or the order came from no target issue ([ADR 2133](../../adr/2133-an-issue-opened-on-a-target-takes-the-milestone-of-the-issue-its-order-came-from.md)).
While that issue cannot be read, the new one does not open.
Its `## Today` names the batch, the Brewery issue, the pull requests of that repository, the latest summary of each step that built there, and the file and line where the gap is.
Its `## What to build` holds the item or the capability as a checkbox.
Every model text is on one line, read for secrets and escaped, as in the [status comment](../humans/github.md).
It is one effect through the ledger, found by its hidden marker before it is applied, and a batch whose status comment already showed its end opens none.

The [merge brief](../humans/github.md) lists under **Filed** what will be filed once the pull request merges, and the status comment links each issue once it is open.

**Code, follow-on issues:** `src/engine/follow-on-issues.ts`
