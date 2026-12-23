# 0840. An unmet item and a missing capability become follow-on issues on the target repository

Date: 2026-12-19 · Status: Accepted · Amends [0356](0356-a-pre-existing-finding-becomes-a-brewery-issue-once-the-pull-request-merges.md) (an unmet item opens no Brewery issue), [0340](0340-a-brewer-s-handover-is-kept-as-a-proposal-and-reaches-no-later-prompt.md) (an out doc may also report capabilities missing), [1434](1434-a-taster-s-approval-with-a-finding-from-before-the-change-sends-no-round-and-its-mark-opens-the-brewery-issue.md) and [1757](1757-an-approving-round-s-mark-files-its-finding-a-cancel-asks-to-unassign-and-a-claim-holds-back-only-an-issue-it-can-have-made.md) (an approving Taster's mark on an unmet item opens no Brewery issue) · Amended by [2129](2129-the-search-for-an-issue-foedrum-opened-starts-an-hour-before-its-batch-was-ordered.md), [2133](2133-an-issue-opened-on-a-target-takes-the-milestone-of-the-issue-its-order-came-from.md) and [2214](2214-a-merged-batch-s-leftovers-go-into-one-issue-per-target-repository.md)

## Context
Foedrum noticed partial work and filed none of it. The acceptance lens judged an item built in part and, when that was minor, the gap stayed in the review notes. A brewer that found the work resting on something that does not exist could only say so in its handover, which no one has to read.

A partial status for brewers, and scoping an order down before it is brewed, were considered and left out until this shows how often the case happens.

## Decision
- **A finding says that it is an unmet item.** A Taster's finding may carry `unmet`, `part` or `missing`, which the default acceptance lens asks for.
- **An out doc may list what is missing.** `missing` holds at most 3 entries of a capability, a file and a line. It is read as the handover is: it fails no attempt, no `output` holds it and no later prompt reads it.
- **Once every pull request of a batch merged, each becomes an issue** on the repository the attempt worked in, with the label `foedrum:follow-on` and no recipe label, through the ledger. Which items count, and what the issue holds, is in [follow-on issues](../design/recipes/follow-on-issues.md).
- **An unmet item is filed once, as a follow-on.** It opens no Brewery issue as a pre-existing finding, whatever a disposition or the Taster's mark says.

## Consequences
- A target repository that refuses the issue (issues turned off, an identity that may not write there) fails the effect on every pass, reported each time, and the batch's later effects, the status comment's last revision among them, wait behind it, as they do for a Brewery issue that cannot open.
- A follow-on in one repository names only that repository's pull requests and work, so a public repository never names a private sibling's.
- A follow-on names the Brewery issue, as a brewed pull request's body does.
- An older Foedrum cannot read an event or an out doc that has `missing` or `unmet`. A Brewery need change nothing by hand: an ended batch recorded neither, so it opens nothing.
- A Brewery with an acceptance lens of its own files no unmet item until that lens asks for `unmet`.
