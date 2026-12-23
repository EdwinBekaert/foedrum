# 1434. A Taster's approval with a finding from before the change sends no round, and its mark opens the Brewery issue

Date: 2026-12-05 · Status: Accepted · Amends [0547](0547-a-taster-that-approves-with-only-minor-findings-the-change-introduced-goes-on-with-no-round.md) (a routed Taster's `done` goes back only on the verdict `changes`; a finding with `introduced: false` no longer sends it back, and `APPROVES_WITH_FINDINGS` goes) and [0356](0356-a-pre-existing-finding-becomes-a-brewery-issue-once-the-pull-request-merges.md) (a Brewery issue also opens for a finding of an approving Taster that has `introduced: false` and no disposition) · Amended by [0840](0840-an-unmet-item-and-a-missing-capability-become-follow-on-issues-on-the-target-repository.md), [1755](1755-five-outside-sized-texts-get-a-cap-where-they-leave-the-engine-or-enter-a-prompt.md) and [1757](1757-an-approving-round-s-mark-files-its-finding-a-cancel-asks-to-unassign-and-a-claim-holds-back-only-an-issue-it-can-have-made.md)

## Context
[ADR 0547](0547-a-taster-that-approves-with-only-minor-findings-the-change-introduced-goes-on-with-no-round.md) kept one path back for an approval: a finding the Taster marked `introduced: false` still sent the batch back for a full round, because a pre-existing finding became a Brewery issue only when a round's disposition marked it `pre-existing` ([ADR 0356](0356-a-pre-existing-finding-becomes-a-brewery-issue-once-the-pull-request-merges.md)).
So one remark on old code cost the Cellarman, Finer, green, Brett and the Tasters again, only for the Cellarman to confirm what the Taster had already said.
Decided on #1434 (Brewery #131).

## Decision
- **A routed Taster's `done` goes back only when its verdict is `changes`.** An approval succeeds, whatever its findings: the verdict is `changes` exactly when the change introduced a blocker or major finding ([ADR 0161](0161-lens-steps-run-a-taster-whose-findings-are-advisory-unless-the-step-blocks.md)), so a finding with `introduced: false` cannot be one of those.
- **A round that goes back carries every finding,** a pre-existing one too, as [ADR 0354](0354-every-finding-of-a-taster-goes-back-along-one-on-findings-route.md) decided. The Cellarman may dispose of it, and his disposition wins over the Taster's mark.
- **The Taster's mark opens the issue.** Once every pull request of the batch merged, a finding of the step's latest attempt, when it approved, with `introduced: false` and no disposition at its place opens a Brewery issue as [ADR 0356](0356-a-pre-existing-finding-becomes-a-brewery-issue-once-the-pull-request-merges.md) does, with the Taster's words, keyed by its step, round and place as before. Its body says the Taster marked it, where a disposition's says what the brewer left. A finding the Cellarman disposed of as `fixed` or `dismissed` opens none, and `pre-existing` opens the issue as before.
- **Only the round the leftovers list is marked.** The pull request's leftovers and the merge brief list the findings of a step's latest attempt only, so an earlier approval's finding, one the Taster did not repeat in a later round, opens no issue: a person never meets an issue for a finding the pull request did not name.
- **A finding of a round that went back and no disposition answered opens none,** as before: only an approval's mark does.
- **The leftovers and the merge brief say it is filed.** The pull request's "What the review left" lists an approving Taster's finding with `introduced: false` as `<step>: pre-existing: …`, where it listed it as `open`, and the merge brief lists it as `pre-existing: …, filed in the Brewery once this merges`; a finding a disposition answered, a finding of a `changes` verdict, and a minor one the change introduced stay `open`.
- **A group goes back when a child asked for changes.** A child that approved with only pre-existing findings has ended and blocks nothing; it is not kept through a round for a sibling any more than one with minor findings is ([ADR 0357](0357-after-a-round-back-a-group-runs-again-only-its-every-round-children-and-those-with-findings.md), [ADR 0547](0547-a-taster-that-approves-with-only-minor-findings-the-change-introduced-goes-on-with-no-round.md)).

## Consequences
- A batch whose Tasters find only old problems goes to its pull request after one tasting round, and each old problem the last round named becomes a Brewery issue when the pull request merges.
- A child that runs again after a round for a sibling may mark the same old code again in its new attempt, and the issue of each attempt is its own, since the key holds the attempt.
- **Migration: none.** No stored data changes; an attempt already recorded as blocked by findings stays so.

## Alternatives considered
- **Keep the round and let the Cellarman mark it:** rejected; it is the cost this decision removes.
- **File the issue from the leftovers on the pull request's merge, not from the ledger:** rejected; [ADR 0356](0356-a-pre-existing-finding-becomes-a-brewery-issue-once-the-pull-request-merges.md) files through the effect ledger so a lost answer finds its issue by its key.
