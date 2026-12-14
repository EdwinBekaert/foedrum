# 0514. A round that commits nothing skips the steps that already checked its tree

Date: 2026-12-03 · Status: Accepted · Amends [0435](0435-a-driver-moves-an-unstarted-attempt-s-deadline-on-a-round-that-dismisses-every-finding-needs-no-commit-and-a-brewer-may-git-rm.md) (a round that dismisses every finding and commits nothing goes back to the step whose findings sent it, where it went on to the Finer before) and [0164](0164-a-batch-merges-its-base-before-its-last-check.md) (a check that passed on the tree a step left is not run, and so merges the base no more, where each round merged it again). · Amended by [0506](0506-a-fix-on-a-finding-about-a-test-the-gauger-committed-goes-to-the-gauger-first.md), [1402](1402-a-conflict-goes-to-the-blender-a-step-that-runs-only-when-a-route-sends-the-batch-to-it.md) and [1415](1415-a-cellarman-round-with-no-commit-goes-on-after-a-gauger-round-that-committed-and-after-a-failure-he-judged-not-in-the-code.md)

## Context
A findings round ran every step after `implement`, whether or not a commit landed. On Brewery batch #76 (#1305), the Cellarman dismissed its one minor finding and committed nothing, and the Finer, green's full checks, Brett and the Tasters all ran on the tree they had already checked. Over that batch 2 of 14 Cellarman attempts and 9 of 12 Finer runs changed nothing, and green and red then ran the full test line for about two hours in total.

## Decision
- **An attempt committed nothing when its tip is the commit its worktree started at** ([ADR 0478](0478-a-step-s-commits-end-at-the-tip-its-attempt-recorded-when-it-finished.md)). Only a succeeded attempt of a step that produces commits has a tip, so no other step is ever read this way.
- **A succeeded round with no commit that a findings route brought back goes straight to the step whose findings sent it** (its group, when that step is a child of a parallel group), as the next step: no Finer, green or Brett runs, since the tree is the one the Tasters read. The group runs again as it does after any round back: the children that found something and the ones that run every round ([ADR 0357](0357-after-a-round-back-a-group-runs-again-only-its-every-round-children-and-those-with-findings.md)). The route's rounds are not counted again: the round that brought the batch back was counted when it was sent.
- **A step after one that committed nothing is skipped when it is a check step that already passed on that same commit**: its latest attempt succeeded, and the commit it checked, the merge of the base it made at its start (ADR 0164) or else the commit its worktree started at, is the commit the earlier step left. The batch goes on to the step after the check. A check that has not run, that failed, or that passed on another commit runs as before. The skip records nothing of its own: no `step.skipped`, since the step is not skipped by its `when`.
- **The step a red proof proves is read as having committed something, whatever its tip**: its red proof runs after every round of it, and a round of it never goes straight back. The proof expects its checks to fail, so its earlier success says nothing of the tree, and the Gauger's tests are the batch's specification.
- **A round with a commit, a round sent back by a failing check or by the conflict with the base, and a step that committed something are unchanged.**

## Consequences
- A batch whose Cellarman dismisses every finding returns to its Tasters at once, and a Finer that finds nothing to simplify no longer costs a second full green.
- A recipe that puts a check step directly after a step that commits nothing gets the skip too, except a red proof after the step it proves; nothing else in the recipe turns it off.
- A round that skips green does not merge the base again: a base that moved since green's last merge is brought in by the next green that runs, as ADR 0164 says, in a round that commits or after a failing check.
- ADR 0435's rule for what ends such a round (every finding dismissed or `pre-existing`, no commit) is unchanged, and so is the default Cellarman.
- An existing Brewery has nothing to change by hand: the rule is the engine's, read from the batch's events and the recipe's step order, so its recipes and brewers keep working as they are and their batches take the shorter path from the next round on.

## Alternatives considered
- **Record a `step.skipped` for the skipped check.** The event carries the `when` that skipped a step, and the batch's skipped steps make a later route back to them a divergence; the check was only not needed this time.
- **Skip the check on a Finer only.** The engine knows no brewer's name; a step that commits nothing and a check that passed on its tree are the facts, and they hold for any recipe.
