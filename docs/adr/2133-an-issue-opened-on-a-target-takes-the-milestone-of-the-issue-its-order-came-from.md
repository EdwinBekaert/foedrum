# 2133. An issue opened on a target takes the milestone of the issue its order came from

Date: 2026-12-22 · Status: Accepted · Amends [0840](0840-an-unmet-item-and-a-missing-capability-become-follow-on-issues-on-the-target-repository.md) (a follow-on issue takes a milestone) and [2132](2132-mutant-survivors-are-filed-at-the-merge-into-one-open-mutants-issue.md) (a new mutants issue takes a milestone) · Amended by [2214](2214-a-merged-batch-s-leftovers-go-into-one-issue-per-target-repository.md)

## Context

Foedrum opens follow-on issues and mutants issues on a target repository.
None of them got a milestone, so a person set each by hand.

## Decision

- A follow-on issue, and a new mutants issue, takes the milestone of the target issue the batch's order came from. A sub-order's batch takes that of the issue its order was split from.
- It takes none when that issue has none or a person deleted it, when the new issue opens in another repository (a milestone's number belongs to its repository), and when the order came from no target issue.
- The milestone is read when the new issue opens, not when the order was made.
- While the target issue cannot be read, the new issue does not open: an answer that does not say the issue was deleted, a 404 among them, fails the effect rather than open an issue without a milestone.
- An open mutants issue that gets another section keeps its own milestone.

## Consequences

- A mutants issue keeps the milestone of the batch that opened it, so it can hold survivors of orders from other milestones.
- A target issue that stays unreadable fails the effect on every pass, and the batch's later effects wait behind it, as for a follow-on the repository refuses ([ADR 0840](0840-an-unmet-item-and-a-missing-capability-become-follow-on-issues-on-the-target-repository.md)).
- A Brewery changes nothing by hand. An issue opened before this is not given a milestone.

## Alternatives considered

- **The milestone of the same title in another repository:** two repositories' milestones with one title need not be the same plan.
