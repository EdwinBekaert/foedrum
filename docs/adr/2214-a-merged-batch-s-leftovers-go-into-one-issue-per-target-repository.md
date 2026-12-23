# 2214. A merged batch's leftovers go into one issue per target repository

Date: 2026-12-23 · Status: Accepted · Amends [0356](0356-a-pre-existing-finding-becomes-a-brewery-issue-once-the-pull-request-merges.md) (only a security finding opens a Brewery issue), [1434](1434-a-taster-s-approval-with-a-finding-from-before-the-change-sends-no-round-and-its-mark-opens-the-brewery-issue.md) (an approving Taster's mark files into the leftovers issue), [0840](0840-an-unmet-item-and-a-missing-capability-become-follow-on-issues-on-the-target-repository.md) (an unmet item and a missing capability open no issue of their own) and [2132](2132-mutant-survivors-are-filed-at-the-merge-into-one-open-mutants-issue.md) (the mutants issue became the leftovers issue)

## Context

A merged batch left its remarks in three places: a Brewery issue per pre-existing finding, a follow-on issue on the target per unmet item and per missing capability, and the mutants issue.
A person had many small issues to read, sort and close, most of them too small to brew alone.

## Decision

- Each target repository has one open leftovers issue, which takes a section per merged batch and works as the mutants issue did. Its label is `foedrum:leftovers`, and it has no brew label.
- A section lists what was already wrong, what is still missing and the mutants no test catches. An item the open issues already list is not listed again.
- An issue is full at `planning.subOrderLines`, counting 50 lines for a mutant and 100 for any other item, or at what GitHub takes as a body. A section is never split.
- A security finding that was there before the change stays out of it and opens an issue of its own in the Brewery, as before. A target repository may be public. The leftovers issue does not mention it, the pull request's body and the merge brief do not name it, and the merge brief and the status comment say only that an issue opens or opened in the Brewery.
- The rules are on [the page of all leftovers](../design/recipes/follow-on-issues.md).

## Consequences

- A person reads one issue per repository and labels it to brew, or cuts an order from it.
- An issue opened before this stays open, and an open mutants issue takes no new section.
- A section that fits no open issue opens a new one, so a batch with much left over still opens an issue of its own.

## Alternatives considered

- **One issue per kind of leftover:** still several places to look, and each too small to brew.
- **Security findings in the target's issue, without their words:** the line would still say where to look.
