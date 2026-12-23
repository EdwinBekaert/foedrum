# 1209. A later round of a guest tasting judges the earlier findings and reads the new commits

Date: 2026-12-20 · Status: Accepted · Amends [1208a](1208a-foedrum-pr-claims-an-open-pull-request-and-holds-its-batch-to-the-head-a-person-approved.md) (`foedrum pr` refuses a pull request a Brewery batch opened), [1208b](1208b-the-guest-tasting-recipe-tastes-a-claimed-pull-request-at-its-approved-head-and-skips-a-proven-dependabot-bump.md) (in a later round the Taster reads from the head reviewed before, not from the base) and [1208c](1208c-a-guest-tasting-ends-at-its-brief-and-a-person-says-whether-it-is-posted-on-the-pull-request.md) (a later brief gives each earlier finding's outcome and marks the earlier brief outdated) · Amended by [2090](2090-an-existing-brewery-changes-nothing-for-a-later-guest-round-and-takes-the-cropper-s-new-text-for-exceptions.md)

## Context
When the author of a guest-tasted pull request pushes, `foedrum pr` orders the new head as a new batch. That batch read everything again: nobody judged whether an earlier finding was fixed or rightly argued, and the old brief stayed as it was. Nothing stopped a guest tasting of a pull request a Brewery batch opened, whose reviews already send that batch back ([0432](0432-a-submitted-review-sends-a-batch-back-and-each-remark-and-failing-check-is-judged.md)). The Brewery and the person who runs it can push as one GitHub login, so the author does not tell the two apart.

## Decision
- **A later round** is a guest tasting of a pull request that has an earlier one whose brief a person answered `post`. A stopped round counts for nothing: nobody was shown its findings. The setup and the checks run again at the new head, as in any round.
- **The findings still open are carried.** The Taster gets each one numbered, and judges it `fixed`, `argued` or `open` with a reason, under `earlier` in its out doc. One it did not judge stays open. A later round carries what is open and what was new, never what an earlier one settled.
- **Only the new commits are read for new findings**, from the last head a Taster read to the new head. The whole change is read instead when that head is the new one, is not on the line to it (a rewritten branch), no Taster read any earlier head, or the base was merged in since, whose diff would otherwise pass for the author's.
- **One brief for the new head** lists each earlier finding's outcome, those open first, ten at most and a count of the rest. Before it is posted the earlier briefs are hidden as outdated, and an earlier brief still unposted then is never posted. It waits for `post` as the first does.
- **No thread is resolved.** A guest brief is one comment with no line threads, so no finding has one.
- **`foedrum pr` refuses a pull request a Brewery batch opened**, naming the batch: one the store holds with that pull request, else the batch its head branch `foedrum/<brewery>/<batch>/<owner>.<name>` names, which covers an archived batch.

## Consequences
- The rounds of a pull request are read from the store. Once rack archives them, a tasting of that pull request starts over.
- A branch someone else named in the Brewery's form is refused too.

## Alternatives considered
- **Read `reviewed..new` even after a merge of the base.** The Taster would raise findings on code the pull request does not change.
- **Edit the earlier brief in place.** The merge brief does not do that yet; the guest brief follows what it does.
- **Tell the Brewery's pull requests apart by their author.** One login pushes both.
