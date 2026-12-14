# 1717. A split order's release closes its target issue once every sub-order merged

Date: 2026-12-09 · Status: Accepted · Amends [0545](0545-a-claimed-order-s-approved-plan-opens-its-sub-orders-under-its-brewery-issue.md) (a person no longer closes the target issue of a split order whose sub-orders all merged) and [0296](0296-a-target-repository-s-pull-request-names-no-brewery-issue-and-the-engine-closes-it.md) (a split order's target issue is closed by its claim's release) · Amended by [1730](1730-a-check-of-a-bug-report-that-says-no-stops-with-its-evidence-and-a-person-closes-the-report-or-brews-it-anyway.md)

## Context
A claimed order whose approved plan splits it opens no pull request of its own, and its sub-orders' pull requests close nothing in the target repository ([ADR 0545](0545-a-claimed-order-s-approved-plan-opens-its-sub-orders-under-its-brewery-issue.md)).
Its claim released with `its pull requests were merged` and left the target issue open, which only a person closed.
Issues blocked by it on GitHub, such as follow-ups of foedrum#908, could not be claimed until then.
A batch that opens one pull request closes its issue through `Closes #n`; only the split order stayed open.

## Decision
- **The release of a split order closes its target issue**, once every sub-order of its latest breakdown merged and none was dropped ([ADR 1570](1570-foedrum-drop-records-that-a-sub-order-is-not-built-and-no-longer-keeps-its-order-open.md)): a due effect `release.target`, an `issue_state` close of the target issue, after `release.order` and before the claim ref (`claimEffectsDue`, `src/engine/issue-claims.ts`).
- **One comment, the release comment**, names the merged pull requests, and the close follows it. A pull request in a repository the target issue's readers cannot read is named by its place only, `a pull request in a private repository` ([ADR 0300](0300-a-public-pull-request-names-a-sibling-in-a-private-repository-by-its-place-only.md)).
- **It happens once**: the ledger records `release.target`, found when the issue is closed already (`null`) or deleted (`gone`), so a restart or a second machine asks the code host nothing more, and an issue a person reopened after the close is not closed again.
- **A split order with a dropped sub-order leaves the target issue open**: its claim still releases and its Brewery issue still closes ([ADR 1570](1570-foedrum-drop-records-that-a-sub-order-is-not-built-and-no-longer-keeps-its-order-open.md)), but it has no `release.target`, and its release comment says the target issue stays open for a person to decide, and to unassign the issue.
- **A cancelled sub-order** keeps the claim held, so nothing is released or closed.
- **A release whose claim ref is released already owes no close**: the ref is the last effect of a release, so a split release recorded before this record is left as it was, and no target issue is closed months later, perhaps one a person kept open or a newer batch claimed again. An existing Brewery has nothing to change by hand.

## Consequences
- The next split order that finishes closes its own target issue, and the issues it blocks become claimable without a person.
- The close is a plain state change: `setIssueState` sends no `state_reason`, the same close the Brewery issue gets.
- A person who closes the target issue first leaves the effect recorded as already done.
- Split orders released before this record keep their target issues open, as they were.

## Alternatives considered
- **Close it from the pass that records the last merge**: side effects go through the driver's ledger ([ADR 0033](0033-chaos-tests-effects-found-by-key-and-leases-at-start.md)), and the release already holds the order of the marks.
- **A second comment naming the pull requests**: the release comment already says the claim ends and is the one place the target issue's readers look.
