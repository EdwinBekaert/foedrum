# Leftovers of a merged batch

What a batch left to do goes to one issue per target repository, the leftovers issue, once every pull request of the batch merged ([ADR 2214](../../adr/2214-a-merged-batch-s-leftovers-go-into-one-issue-per-target-repository.md)).
A security finding goes to the Brewery instead ([below](#a-security-finding)).
No issue Foedrum opens for a leftover gets a recipe label, so nothing is brewed until a person labels it.

## What is listed

A batch has one section for each repository where it left something not listed yet: its id, its pull requests in that repository, and up to three lists.

- **Already wrong:** a Taster's finding that a brewer left as pre-existing, or that an approving Taster marked as there before the change ([tasting](tasting.md)), and a Finer's test findings ([fining](fining.md)).
  One a brewer left as pre-existing goes to a later round of its step only when that round raised it again, at the same place by the same lens, and settled it: a disposition answered it there, the Taster's mark files it as there before the change, or it is an unmet item now.
  An answer other than `pre-existing` settles it only when no round after that one raised it again.
  Raised again and no more, it leaves the earlier answer standing, and so does one with no file, since no place tells it from another.
  An approving Taster's mark goes to any later round that raised the finding again, at the same place by the same lens, settled or not ([ADR 1757](../../adr/1757-an-approving-round-s-mark-files-its-finding-a-cancel-asks-to-unassign-and-a-claim-holds-back-only-an-issue-it-can-have-made.md)).
  Of the findings an approving Taster marked, a step files ten at most, counted across its rounds (ADR 1757).
  A round two attempts answered, as the Gauger and the step it hands on to, holds what each of them answered.
  An attempt that no findings route brought back, as one a rewind scheduled, answers the findings of a step's latest round that no attempt answered; an answer of it that names no step counts for one step only, the one that raised a finding at its place latest.
  A person's skip takes back no earlier `pre-existing` answer: the finding that answer left is still filed, unlike one a person [ignored](#an-ignored-finding).
- **Still missing:** unmet items of the order and missing capabilities.
  An unmet item is a Taster's finding with `unmet`, `part` or `missing`, which the [acceptance lens](../../../defaults/lenses/diff/acceptance.md) asks for.
  The latest review of its step says what still stands, less what a disposition marked `fixed` or `dismissed`.
  An item of an earlier review that no later one raised again stands only when it was marked `pre-existing`: otherwise the later review found it done.
  Two reviews raise the same item when their findings are at the same place, or, with no file, say the same, by the same lens.
  Ten at most per step.
  A missing capability is an entry of an out doc's `missing` list ([the out doc contract](out-doc.md)), whatever the attempt's status, one per capability and repository, as first reported, ten at most per batch.
- **Mutants no test catches:** the survivors a blocking Brett step left, which [tasting](tasting.md) says.
  Each step's list names fifty at most and counts the rest.

An item of the first two lists is a checkbox with its kind (`Finding`, `Unmet` or `Capability`), place and words.
Under it come what it is (a Taster's severity, with whether an unmet item was built in part or not built, `a test finding` or `missing capability`), the step that found it and, for a Taster's finding listed as already wrong, why it was left.
Every model text is on one line and read for secrets; an item's is escaped as in the [status comment](../humans/github.md), and a mutant's stands in a fence.
The repository is that of the worktree the attempt that said it ran in.
A resumed attempt makes no worktree of its own and ran in that of the session it continues, and one whose new session took a worktree over ran in that one (`ranIn`, `src/engine/ran-in.ts`).

## An ignored finding

A finding a person ignored at a findings stop is listed neither as already wrong nor as still missing, and opens no issue in the Brewery, whatever an earlier round answered ([ADR 2241b](../../adr/2241b-a-finding-a-person-ignored-is-no-open-work.md)).
The ignore covers that step's finding by its lens and place, or with no file by its words, in every round up to the latest one that raised it as the person read it: the same place, lens, severity and why.
In that latest round it covers only a finding with the same why, since the round can hold another one at the same place; an earlier round may have worded it differently.
A later round that raises a finding there raises it anew.

## The issue

A section goes at the end of the open issue of the repository that the Brewery's login opened, that carries `<!-- foedrum:leftovers-issue -->` and that is not labelled `foedrum:brew`; the text already there stays.
A new one, labelled `foedrum:leftovers` alone, the label made first, opens when none is open or the open one is full.
It takes the milestone of the target issue the batch's order came from, a sub-order's from the issue its order was split from, and none when that issue has none, was deleted or is in another repository, or the order came from no target issue ([ADR 2133](../../adr/2133-an-issue-opened-on-a-target-takes-the-milestone-of-the-issue-its-order-came-from.md)).
While that issue cannot be read, the new one does not open, and an open one keeps its own milestone.
An issue is full at `planning.subOrderLines`, counting 50 lines for a mutant and 100 for any other item, or at what GitHub takes as a body.
A section is never split: a batch with more than fits one issue opens one of its own, and what GitHub cannot take is counted, in a mutant list cut short or at the section's end.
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
A security finding that would be listed as already wrong, by the rules [above](#what-is-listed), opens an issue of its own in the Brewery instead once every pull request of the batch merged, labelled `foedrum:pre-existing` ([ADR 0356](../../adr/0356-a-pre-existing-finding-becomes-a-brewery-issue-once-the-pull-request-merges.md)), and never goes to a target repository, which may be public: the finding would be readable there before it is fixed.
The leftovers issue does not mention it.
A `pre-existing` answer that names no step counts for one step, yet leaves a security finding of another at its place as pre-existing too, when that finding has a file and no answer of its own and the answer came after its round.
The Brewery issue of that finding does not repeat the answer's words, which may be about the other one.
Neither the pull request's body nor the merge brief names as open, left as pre-existing, left open by a skip or ignored a security finding that the Taster says was there before the change, or that a `pre-existing` answer can be about.
An answer can be about a finding with a file when it is at its place, names that finding's step or none, and came after the finding's round.
One that came before that round counts only when it left an earlier finding of that step with the same lens and place as pre-existing, so a new finding of another lens, or one raised again after a fix, is named as open.
No place tells a finding about the change as a whole from another, so an answer is about one only when a round paired the two, and a later finding of the step in the same words counts with it.
A guest brief names no such finding either, and neither brief names an item of the risk left that is of the security lens: one that starts with it, or that starts with none of its step's lenses while the step runs it ([ADR 2249b](../../adr/2249b-a-guest-brief-and-the-risk-left-follow-the-merge-brief-s-rule-on-what-is-named.md)).
One a person's skip went past is still counted in the `and <n> more` of the findings left open by a skip, and an ignored one is left out.
A step files ten marked findings at most, security ones too, and the merge brief counts the rest as not filed.
A skipped or ignored finding names no attempt, so it counts as a security one when any attempt of its step, by the recipe that attempt was scheduled under, would make it one.
They hold back a `pre-existing` answer too when it may be about a security finding.
Any answer at the place of a security finding is one, whichever finding it answers, and a leftovers issue then lists the other finding it answers without saying why it was left.
One that answers no finding of its round also counts by that round's step.
One at a place no finding has that names no step, whose line may then be wrong, or that no round holds, also counts by whether any step that tasted is a security one.
An answer at a place no finding has opens no issue.
The status comment's **Filed** line gives that issue's number and says only that an issue opened in the Brewery.
The status comment is on the Brewery issue, so its **Findings** section names a security finding as any other.
A security finding that is no unmet item, and that a brewer dismissed or marked fixed, opens no issue, and the line of that answer is not held back: the merge brief lists it as any other, and so does the pull request's body, but for a fixed one, which it never lists.
A skip or an ignore opens no issue of its own: a security finding the change introduced, which nothing left as pre-existing, is listed as any other finding a person skipped past or ignored.
An [ignored](#an-ignored-finding) one that something did leave as pre-existing opens no issue either, and stays held back as above.

## The merge brief and the status comment

The [merge brief](../humans/github.md) lists under **Filed** what goes to a leftovers issue once the pull request merges, thirty lines at most with a count of the rest, the mutants of a repository as one count.
The brief does not read the issue, so it may name an item the issue already holds.
For a security finding it says only that an issue opens in the Brewery.
The status comment links once each leftovers issue that took a section of the batch, with the number of items the section added.

**Code, leftovers:** `src/engine/leftovers.ts`, `src/engine/mutants-cap.ts`, `src/engine/follow-on-issues.ts`, `src/engine/pre-existing-issues.ts`, `src/engine/security-findings.ts`
