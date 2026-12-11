# 1757. An approving round's mark files its finding, a cancel asks to unassign, and a claim holds back only an issue it can have made

Date: 2026-12-11 · Status: Accepted · Amends [1434](1434-a-taster-s-approval-with-a-finding-from-before-the-change-sends-no-round-and-its-mark-opens-the-brewery-issue.md) (every approving round's mark files its finding, not the latest attempt's alone), [0466](0466-a-cancel-closes-a-claimed-order-s-brewery-issue-and-takes-the-intake-label-off.md) (a cancel's comment on the target issue asks to unassign it again) and [1381](1381-a-claimed-issue-s-recipe-label-is-copied-onto-its-brewery-issue-when-it-opens.md) (an opening claim holds back only a Brewery issue of the claimant's that can be its own)

## Context
A re-review of six pull requests on 2026-12-10 found six gaps (#1757, Brewery #311). Three of them contradict a line of an accepted record:
- [1434](1434-a-taster-s-approval-with-a-finding-from-before-the-change-sends-no-round-and-its-mark-opens-the-brewery-issue.md) marked only a step's latest attempt, so that the pull request never files a finding it did not list. When the checks fail and the batch goes back, a Taster that approves again without the finding, or a group that runs an approving child again after a sibling's round, drops the mark: the finding is filed nowhere and listed nowhere.
- [0466](0466-a-cancel-closes-a-claimed-order-s-brewery-issue-and-takes-the-intake-label-off.md) took the unassign sentence off a cancel's comment. The assignee stays after a cancel, and another Brewery's intake takes no issue assigned to this one's login, so a teammate who puts the label back finds the issue never claimed.
- [1381](1381-a-claimed-issue-s-recipe-label-is-copied-onto-its-brewery-issue-when-it-opens.md) held back every Brewery issue of the claimant's login while any claim had no Brewery issue recorded. A claim whose open effect keeps failing, as when its target issue was transferred or deleted, then held back every order the person files, with no line saying why.

## Decision
- **Every approving round's mark files its finding.** Once every pull request of the batch merged, a finding of any approving round of a Taster's step with `introduced: false` and no disposition at its place opens a Brewery issue, keyed by its step, round and place as before. A later round that raised the same finding again, at the same place by the same lens, settles it instead: its mark files it once from that round, its disposition files or does not as its own says, and its fix files nothing. The merge brief lists the marks of an earlier approving round that no later round raised again, as it lists the latest round's.
- **A cancel's comment on the target issue asks to unassign the issue,** as that of every other end that leaves the assignee does. The label still goes, so a person who puts it back starts the issue over.
- **An opening claim holds back only a Brewery issue that can be its own:** one of the claimant's login created no earlier than the claim, give or take 30 seconds of the difference between the code host's clock and the driver's, and titled as the claim's target issue. The claim's title is the one `batch.ordered` records when the intake claims the issue, so a target issue that was transferred or deleted since is still known by it; a claim ordered by hand records none and takes the listing's. What neither says never rules an issue out.
- **A pass reads the state before it lists as well as after,** and leaves alone an issue brewed in either, so a cancel's release a tick applied while the pass listed never lets the stale listing claim the issue again.
- **A claimed order's breakdown is found under its Brewery issue** when an order is continued, so a paused claimed split order with only unstarted sub-orders waits for a slot at the limit, as [0545](0545-a-claimed-order-s-approved-plan-opens-its-sub-orders-under-its-brewery-issue.md) named.
- **The first push replaces a tip another batch of this Brewery pushed** to the branch name, though the newest pull request ended at another commit.

## Consequences
- A finding an approving round marked is filed once even when a later round approves without it; one an earlier round marked and a later round raised again as introduced and fixed is filed nowhere.
- The same finding worded differently in a later round is still one finding, since the words are not compared; two findings of one lens at one place in the same round count as one when a later round raises either.
- The same finding moved to another line by a fix round counts as another finding: its earlier mark and its later one each file an issue, since neither the line nor the words are compared.
- An order the claimant files while a claim opens, with a title that differs from its target issue's, is queued at once.
- A target issue retitled between its claim and the opening of its Brewery issue leaves that Brewery issue, which copies the title when it opens, unmatched by the recorded title: it is queued as an order of the Brewery's own until the ledger records it.
- **Migration: none.** `batch.ordered` gains a `title`, optional because a hand order and a Brewery issue's order have none, not for data written before it.

## Alternatives considered
- **Compare a raised-again finding by its words:** rejected; a new attempt rewords its `why`, so the same defect would be filed twice.
- **Unassign the issue in the release instead of asking:** rejected; the person's assignment is theirs, and every other ending already asks.
- **Filter the listing by what was brewed before it:** rejected; it takes the claim's target issue out of the listing the claim's title is read from.
