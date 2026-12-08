# 1660. A sub-order waits on the "blocked by" links of its Brewery issue

Date: 2026-12-08 · Status: Accepted · Amends [0211](0211-the-intake-starts-ready-sub-orders-at-their-order-s-rank-once-their-blockers-merged.md) (a `code` dependency of the plan no longer holds a sub-order in the ready set; its Brewery issue's links do) and [0433](0433-the-intake-holds-an-issue-while-an-issue-it-is-blocked-by-on-github-is-open.md) (a sub-order is held by GitHub's links too, no longer left to the ledger), [0545](0545-a-claimed-order-s-approved-plan-opens-its-sub-orders-under-its-brewery-issue.md) (a claimed order's sub-orders start once the links of their Brewery issues are closed, a `code` blocker's merge no longer holds them) and [1570](1570-foedrum-drop-records-that-a-sub-order-is-not-built-and-no-longer-keeps-its-order-open.md) (a `code` dependant of a dropped sub-order starts once its link is removed, where it stayed held until a person dropped it too or planned the order again). Keeps [0216](0216-a-release-blocker-is-done-once-its-repository-is-released-after-its-merge.md).

## Context
An approved plan becomes Brewery sub-issues with "blocked by" links (ADR 0285), and `order.decomposed` records each sub-order and every "waits on" link.
From then on the links on GitHub were only a copy: the ready set started a sub-order once every blocker in the recorded `dependencies` was done, so a person who removed a link on GitHub changed nothing, and no command changed an approved sub-order's waits.
A claimed issue worked the other way: the intake read GitHub's links before it claimed (ADR 0433).
In Brewery #908's plan, sub-order `recipe-set` was dropped because its `offered` field was not needed, and `learnings-input` stayed held on it though nothing it built needed it.

## Decision
- **GitHub's links decide.** A sub-order starts only while no issue its Brewery issue is "blocked by" is open, read as a claimed issue's blockers are (ADR 0433): the listing's `issue_dependencies_summary.blocked_by` says whether any is open, and then the intake reads the links of the sub-order's issue number when its walk reaches it with a free slot and no limit holding it.
  Removing a link lets it start once its other blockers are done; adding one holds it.
- **The record stays the plan's.** `order.decomposed` keeps the plan's dependencies, and the ready set still reads a `release` dependency from it, since GitHub's links cannot say a blocker was released (ADR 0216). It reads no `code` dependency.
- **A link to a merged blocker holds nothing.** A blocker whose pull request the plan's record shows merged is done though GitHub closes its issue a step later, so an open link to it is passed over; a link a person added to any other open issue holds.
- **A dropped blocker that is still linked keeps holding** (ADR 1570), though a drop closes its Brewery issue, so the intake reads the links of a sub-order whose plan names a dropped blocker even when its listing counts none. Taking the link off GitHub lets the sub-order start.
- **The hold says which link.** It is the hold of ADR 0433: serve's `<repo>#<n> waits: blocked by #3 (open)`, and `blocked by #2 (dropped)` for a dropped blocker still linked. A link to an issue of another repository is never taken for the plan's merged or dropped sub-order of the same number.
- **A read that fails starts nothing**, as for an issue: the pass reports it, leaves the sub-order for the next pass and goes on.

## Consequences
- A person can unlink a sub-order from a blocker the plan no longer needs, or hold one back, with no command.
- A sub-order waits for a close where it waited for a merge, but the blocker's pull request closes its issue when it merges, and a merged blocker's open link holds nothing, so a sub-order starts at the first pass after the merge as before.
- A sub-order held by a link is held with no record: the next pass reads GitHub again, so a restart holds the same. `foedrum status` reads the store alone and shows no line for it; the order's status comment still lists a dependant of a dropped sub-order as keeping the order open.
- A `release` dependant of a dropped sub-order stays held, as ADR 1570 decided: no release of what was not built will come, and a person drops it too or plans the order again.
- A sub-order whose plan names a dropped blocker costs one read of its links per pass while it waits.
- Old logs fold as before: the recorded dependencies are unchanged, and nothing migrates.

## Existing Brewery
Nothing by hand: no file or setting changes. A sub-order held behind a dropped blocker starts once its link to it is removed on GitHub.

## Alternatives considered
- **Record the links in the store when they are read.** A second record of what GitHub says, which a person's edit would leave out of step, as ADR 0433 decided for issues.
- **A command that edits an approved sub-order's waits.** The links on GitHub are already where people see and change them.
- **Read every sub-order's links each pass.** One request per sub-order for those with none, where the listing's count says it already.
