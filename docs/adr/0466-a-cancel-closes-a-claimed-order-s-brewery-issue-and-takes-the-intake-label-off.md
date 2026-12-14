# 0466. A cancel closes a claimed order's Brewery issue and takes the intake label off

Date: 2026-11-30 · Status: Accepted · Amends [0043](0043-target-repository-issues-as-a-work-queue-claimed-by-a-ref.md) (what a cancel leaves on the target issue and in the intake), [0144](0144-a-claimed-target-issue-gets-a-brewery-issue-that-is-its-order.md) (a cancel no longer leaves the Brewery issue open for the next batch to reopen) and [0329](0329-one-number-per-piece-of-work.md) (which Brewery issue is alive) · Amended by [1757](1757-an-approving-round-s-mark-files-its-finding-a-cancel-asks-to-unassign-and-a-claim-holds-back-only-an-issue-it-can-have-made.md)

## Context
A cancel released the claim and left the rest: the Brewery issue stayed open and stayed the target issue's number, the intake label stayed on the issue, and the intake skipped every issue with a batch in the log, cancelled or not, so putting the label back or unassigning the issue never started it over. On 2026-11-27 foedrum#1175 was cancelled and rewritten to start over, and Brewery issue #34 stayed open; it was claimed again only because the event log had been reset. On 2026-11-30 two Brewery issues of cancelled batches were closed by hand.

## Decision
- The release of a cancelled claimed batch closes its Brewery issue, after a comment on it saying the batch was cancelled and by whom (`release.order_comment`, `release.order`, the keys a merge's close uses), and removes the intake label from the target issue (`release.intake`). Its comment on the target issue no longer says to unassign the issue.
- A Brewery issue a cancel closed is no order any more: `liveOrderOf` reads it as gone, as a deleted one, and the next batch of the issue opens its own instead of reopening it. A merge's close is as before: the next batch reopens it.
- The intake skips a target issue for its batches only while its latest batch is not cancelled with its release done (`brewedIn`). The claim ref is the Brewery's own until that release is done, and a new batch before then would lose it to the old batch's `release.ref`.
- An issue whose label a person puts back after a cancel is claimed as a new order, as if never brewed; an issue whose label was not put back is left alone. The label is approved as for any issue (ADR 0359).
- A Brewery issue of the Brewery's own, not a claim, is closed by a person as before.

## Consequences
- A cancel leaves no open Brewery issue and no intake label: the person who cancelled starts over by labelling again.
- The Brewery issue is private, so its comment names the batch and who cancelled; nothing of it is public.
- A Brewery issue a person deleted by hand still counts as the target issue's number until one of the batch's own effects finds it gone; this decision does not change that.
- **Migration:** none until the first publish. An older cancelled batch whose claim ref is released (the last effect of its release) stays as it is, and the driver asks nothing more of it: the intake keeps skipping its issue, whether its label is put back or not, because its release never recorded `release.intake` (`brewedIn` reads it as not done). Its Brewery issue stays the issue's number until a person closes it and `foedrum order <its Brewery issue>` starts the work over; closing it by hand records no `release.order`, so `foedrum order <alias>#<n>` is still refused with that number.

## Alternatives considered
- **Leave the Brewery issue open for a person to close:** the case that cost two hand closes in one day.
- **Keep skipping every issue with a batch, and unassign to start over:** the intake never claims it again, so unassigning does nothing.
