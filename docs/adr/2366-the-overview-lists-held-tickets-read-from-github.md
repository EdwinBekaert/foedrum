# 2366. The overview lists held tickets, read from GitHub

Date: 2026-12-27 · Status: Accepted · Amends [2228](2228-the-barkeeper-groups-files-labels-and-closes-issues-and-sends-a-pull-request-back.md) (`foedrum barkeeper --json` reads the held tickets from GitHub, not the event log alone) and [1211b](1211b-the-barkeeper-keeps-notes-and-a-fresh-session-starts-from-the-store.md) (the start text holds the held tickets too)

## Context

A Brewery issue labelled `needs-refinement` is held until a person settles its open points and takes the label off.
The overview took what waits on the engineer from the Stuck batches alone, so neither it nor the Barkeeper named such an issue, and its order read as waiting with nothing to do.
The event log does not say whether a person has taken the label off, or whether a blocker is still open.

## Decision

- **`waits` lists every held ticket** after the Stuck batches: each open issue of the Brewery repository labelled `needs-refinement`, the label compared without case, whoever opened it, pull requests left out.
  Each has its number, title and link, what its body's `- Not ready:` line says when it has one, and the number and link of each open blocker.
- **The held tickets are read from GitHub at each call**, their blockers too where GitHub counts an open one.
  The rest of the overview still comes from the event log.
- **An unread part is said, never guessed.** The command prints what it could read, `heldUnread` says what it could not and why, and a ticket whose blockers were not read has no `blockedBy` rather than an empty one.
- **The start text of the Barkeeper's session** lists the held tickets, in its tags as data, and says that nothing waits only when no ticket is held either and all of them were read.
- **The default Barkeeper prompt** names each held ticket when asked what waits and says whether it can be answered now, and writes every issue and pull request number as a link.

## Consequences

- `foedrum barkeeper --json` now needs GitHub for a complete answer, and each call lists the Brewery's open issues.
- A Brewery with no event store still lists its held tickets.
- The title and `Not ready:` line of an issue that someone outside `users` opened now reach the Barkeeper, whose rights limit what such text can steer it to.
- The blockers are GitHub's open ones, without the plan's record the intake also reads: one whose work merged and whose issue is still open is listed, and a dropped sub-order whose issue is closed is not.
- A Brewery with its own `brewers/barkeeper.md` adds the two prompt rules to it by hand; any other need do nothing.

## Alternatives considered

- **Keep to the event log.** It cannot tell that a label was taken off or a blocker closed.
- **Leave a ticket out when its blockers cannot be read.** It still waits on the engineer.
