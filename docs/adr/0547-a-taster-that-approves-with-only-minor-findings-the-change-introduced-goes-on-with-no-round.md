# 0547. A Taster that approves with only minor findings the change introduced goes on with no round

Date: 2026-12-04 · Status: Accepted · Amends [0354](0354-every-finding-of-a-taster-goes-back-along-one-on-findings-route.md) (not every finding goes back: a routed Taster's `done` with only minor findings the change introduced succeeds) and [0357](0357-after-a-round-back-a-group-runs-again-only-its-every-round-children-and-those-with-findings.md) (such a child ended with its approval, but a round back for a sibling runs it again, since the round answered its minor findings; only a child that approved with none is kept) · Amended by [1434](1434-a-taster-s-approval-with-a-finding-from-before-the-change-sends-no-round-and-its-mark-opens-the-brewery-issue.md) and [2214](2214-a-merged-batch-s-leftovers-go-into-one-issue-per-target-repository.md)

## Context
A Taster's verdict is `changes` exactly when the change introduced a blocker or major finding ([ADR 0161](0161-lens-steps-run-a-taster-whose-findings-are-advisory-unless-the-step-blocks.md)).
[ADR 0354](0354-every-finding-of-a-taster-goes-back-along-one-on-findings-route.md) sent every finding of a routed Taster back, an approval's minor ones too, so a Taster that approved with one minor finding cost a round: Cellarman, Finer, green, Brett, and a fresh session of every Taster that reviews the whole change again.
That session finds new minor points, and the rounds do not run dry.
On #1371 five rounds ran, the last ones with only minor findings, and the last fix round used up the Cellarman's attempts; #1396 stopped the same way on one minor finding after three rounds.
Decided on #1414 (Brewery #114).

## Decision
- **A routed Taster's `done` goes back when its verdict is `changes` or any finding has `introduced: false`.** Otherwise it succeeds: with no finding, or with minor findings only, since an approval has no introduced blocker or major ([ADR 0161](0161-lens-steps-run-a-taster-whose-findings-are-advisory-unless-the-step-blocks.md)). The test is the verdict rule's own, so a verdict and the route cannot disagree.
- **When a round goes back, every finding goes back with it,** the minor ones too, as [ADR 0354](0354-every-finding-of-a-taster-goes-back-along-one-on-findings-route.md) decided: the round that fixes the major finding fixes the minors along.
- **A finding the change did not introduce keeps its path.** A round with one goes back, so the Cellarman gives it the `pre-existing` disposition and a Brewery issue follows ([ADR 0356](0356-a-pre-existing-finding-becomes-a-brewery-issue-once-the-pull-request-merges.md)); a minor one that is pre-existing is no exception.
- **The minor findings a Taster approved with are kept.** The attempt succeeded, so the pull request lists them among what the review left (`<step>: open: <lens>, minor in <file>:<line>: <why>`, [ADR 0451](0451-how-this-was-brewed-is-one-line-and-the-merge-brief-counts-its-checks-in-one.md)), the status comment lists them, and the merge brief's Findings section lists them as open and counts those past its cap, as they were for a succeeded Taster before.
- **A group goes back when any child was blocked by findings,** that is, asked for changes or has a pre-existing finding, with every child's findings in its route input, a child that approved with only minors under `approves with findings` ([ADR 0349](0349-a-group-s-round-back-carries-every-finding-of-the-round.md)). When no child was blocked, the group succeeds and the batch goes on. A child that approved with only minors has ended, but it is not kept through the round as a child with no finding is ([ADR 0357](0357-after-a-round-back-a-group-runs-again-only-its-every-round-children-and-those-with-findings.md)): its minors went back and the round answers them, so it runs again, and its new attempt, not the old minors, is what the pull request lists as left.
- **Plan lenses follow the same rule.** The order keeps today's rule for them unless a reason is found, and one was: the rule is the runner's for every routed Taster, and a plan lens's findings that a succeeded attempt leaves already reach a person, since gate 1's Review section lists a succeeded plan lens round's findings as advisory ([ADR 0318](0318-a-plan-lens-s-findings-go-back-to-the-plan-step-and-the-plan-comment-lists-the-review-notes-left.md)). Keeping today's rule for them would need the lens in the runner's limits, which a one-lens step does not carry, for a cost this decision avoids: a plan review that does not run dry on minor notes before the person reads them.
- **`APPROVES_WITH_FINDINGS`** stays for the round that still goes back with an approval: one with a finding the change did not introduce.

## Consequences
- A batch whose Tasters find only minor points goes to its pull request after one tasting round, and the points are in the pull request's leftovers for a person.
- A minor finding of an approving Taster is never fixed or dismissed by the Cellarman unless a blocker, a major or a pre-existing finding sends the batch back in the same round. The maintainer's rule of ADR 0354, that a finding never waits for a person, now holds for every finding but these.
- A child that approved with minors runs again after a round for a sibling, so the fix of its minors is reviewed and the pull request never lists as left a minor finding the round fixed.
- The Stuck reason of a route that ran out lists the findings of the round that went back, which hold at least one finding of a kind that goes back.
- **Migration: none.** No stored data changes; an attempt already recorded as blocked by findings stays so.

## Alternatives considered
- **Send minor findings back only with a counter, one round at most:** rejected; the round it saves is the cost the order sets out to remove, and the findings still reach a person through the leftovers.
- **Let a minor pre-existing finding go on too:** rejected; the pull request's pre-existing list and the Brewery issue of ADR 0356 need a Cellarman's `pre-existing` disposition, which only a round gives.
- **Keep today's rule for plan lenses:** rejected, for the reason above.
