# Leftovers of a merged batch

What a batch left to do goes to one issue per target repository, the leftovers issue, once every pull request of the batch merged ([ADR 2214](../../adr/2214-a-merged-batch-s-leftovers-go-into-one-issue-per-target-repository.md)).
A security finding goes to the Brewery instead ([below](#a-security-finding)).
No issue Foedrum opens for a leftover gets a recipe label, so nothing is brewed until a person labels it.

## What is listed

A batch has one section for each repository where it left something not listed yet: its id, its pull requests in that repository, and up to three lists.

- **Already wrong:** a finding left as pre-existing, or one an approving Taster marked as there before the change ([tasting](tasting.md)), and a Finer's test findings ([fining](fining.md)).
  A finding with a file that a later round of its step raised again, at the same place by the same lens, and settled, is left to that round: a disposition answered it there, the Taster marked it as there before the change, or it is an unmet item now.
  Raised again and no more, it leaves the earlier answer standing.
  An attempt that no findings route brought back, as one a rewind scheduled, answers the findings of a step's latest round that no attempt answered.
  Of the findings an approving Taster marked, a step files ten at most, counted across its rounds ([ADR 1757](../../adr/1757-an-approving-round-s-mark-files-its-finding-a-cancel-asks-to-unassign-and-a-claim-holds-back-only-an-issue-it-can-have-made.md)).
- **Still missing:** unmet items of the order and missing capabilities.
  An unmet item is a Taster's finding with `unmet`, `part` or `missing`, which the [acceptance lens](../../../defaults/lenses/diff/acceptance.md) asks for.
  The latest review of its step says what still stands, less what a disposition marked `fixed` or `dismissed`.
  An item of an earlier review that no later one raised again stands only when it was marked `pre-existing`: otherwise the later review found it done.
  Two reviews raise the same item when their findings are at the same place, or, with no file, say the same, by the same lens.
  Ten at most per step.
  A missing capability is an entry of an out doc's `missing` list ([the out doc contract](out-doc.md)), whatever the attempt's status, one per capability and repository, as first reported, ten at most per batch.
- **Mutants no test catches:** the survivors a blocking Brett step left, which [tasting](tasting.md) says.
  Each step's list names fifty at most and counts the rest.

An item of the first two lists is a checkbox with its place and words, then its severity or how it was judged, the step that found it, and for a Taster's finding why it was left.
Every model text is on one line and read for secrets; an item's is escaped as in the [status comment](../humans/github.md), and a mutant's stands in a fence.
The repository is that of the worktree the attempt that said it ran in.
A resumed attempt makes no worktree of its own and ran in that of the session it continues (`ranIn`, `src/engine/ran-in.ts`).

## The issue

A section goes at the end of the open issue of the repository that the Brewery's login opened, that carries `<!-- foedrum:leftovers-issue -->` and that is not labelled `foedrum:brew`; the text already there stays.
A new one, labelled `foedrum:leftovers` alone, the label made first, opens when none is open or the open one is full.
It takes the milestone of the target issue the batch's order came from, a sub-order's from the issue its order was split from, and none when that issue has none, was deleted or is in another repository, or the order came from no target issue ([ADR 2133](../../adr/2133-an-issue-opened-on-a-target-takes-the-milestone-of-the-issue-its-order-came-from.md)).
While that issue cannot be read, the new one does not open, and an open one keeps its own milestone.
An issue is full at `planning.subOrderLines`, counting 50 lines for a mutant and 100 for any other item, or at what GitHub takes as a body.
A section is never split: a batch with more than fits one issue opens one of its own, and what GitHub cannot take is counted at its end.
An item is left out when an open leftovers issue not labelled `foedrum:brew` already holds one of the same kind at the same place with the same words, ticked or not, and one with no place when it holds one of the same kind with the same words.
A mutant is left out by its file and edit, and one with no edit by its file, line and bug.
A section is one effect through the ledger per batch and repository, `[batchId, "leftovers.<repo>"]`, found by its hidden marker before it is applied, so a restart adds none twice.
A batch whose status comment already showed its end files nothing.
The issues opened before this page's rules stay as they are, and an open mutants issue takes no new section.

## A security finding

A security finding is one of the security lens, named by the finding or by its step.
A step that runs the security lens among others makes each of its findings one, whatever lens the finding names, as `deep-brew`'s last Taster does ([defaults](defaults.md)).
One whose attempt's recipe the Brewery no longer has, and that names no lens, counts as one.
An unmet item is listed as still missing, whatever its lens or step.
When a security finding was there before the change it opens an issue of its own in the Brewery once every pull request of the batch merged, labelled `foedrum:pre-existing` ([ADR 0356](../../adr/0356-a-pre-existing-finding-becomes-a-brewery-issue-once-the-pull-request-merges.md)), and never goes to a target repository, which may be public: the finding would be readable there before it is fixed.
The leftovers issue does not mention it, and neither the pull request's body nor the merge brief lists it as open or left as pre-existing.
The status comment's **Filed** line gives that issue's number and says only that an issue opened in the Brewery.
The status comment is on the Brewery issue, so its **Findings** section names a security finding as any other.
A security finding that is no unmet item, and that a brewer dismissed or marked fixed, or a person's skip went past or a person ignored, opens no issue and is not held back: the merge brief lists it as any other, and so does the pull request's body, but for a fixed one, which it never lists.

## The merge brief and the status comment

The [merge brief](../humans/github.md) lists under **Filed** what goes to a leftovers issue once the pull request merges, thirty lines at most with a count of the rest, the mutants of a repository as one count.
The brief does not read the issue, so it may name an item the issue already holds.
For a security finding it says only that an issue opens in the Brewery.
The status comment links once each leftovers issue that took a section of the batch, with the number of items the section added.

**Code, leftovers:** `src/engine/leftovers.ts`, `src/engine/mutants-cap.ts`, `src/engine/follow-on-issues.ts`, `src/engine/pre-existing-issues.ts`, `src/engine/security-findings.ts`
