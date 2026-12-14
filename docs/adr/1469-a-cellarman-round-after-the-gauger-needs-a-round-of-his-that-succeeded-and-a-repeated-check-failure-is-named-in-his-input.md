# 1469. A Cellarman round after the Gauger needs a round of his that succeeded, and a repeated check failure is named in his input

Date: 2026-12-06 · Status: Accepted · Amends [1415](1415-a-cellarman-round-with-no-commit-goes-on-after-a-gauger-round-that-committed-and-after-a-failure-he-judged-not-in-the-code.md) (the two conditions of its two rounds that read a round of his that did not succeed, and a failure that the input did not name). · Amended by [1683](1683-the-retry-after-a-guard-hand-over-is-told-what-the-gauger-s-round-did.md) and [1798g](1798g-a-gauger-or-cellarman-round-that-commits-nothing-ends-done.md)

## Context
A full read of ADR 1415's change found two gaps.
- **A refused first round counted as his round before the Gauger's.** The tests guard refuses his first round and hands it to the Gauger. The Gauger starts from the tests, so the refused code is gone, and commits. His next round has no route, so a `done` with no commit succeeded on a tree with none of his code, and green failed a round later. ADR 1415's own reason is that his first round has code to write.
- **The prompt asked for a judgement his input could not support.** The prompt says no finding is given after a second failure of the check on the same tree, but the route input of a failed check showed only that step's reason and readings. On a second failure he answered `not-this-changes`, and the batch stopped as a divergence instead of reaching a person with his question.

## Decision
- **His round right after a Gauger round that committed goes on only when one of his attempts before the Gauger's round succeeded.** A refused round, or any attempt that did not succeed, leaves none of his code on the tree the Gauger started from, so it does not count as his round before the Gauger's. Any succeeded attempt before the Gauger's round counts, not only the latest: a refused later round does not undo an earlier one that succeeded. A `done` with no commit in the other case is the divergence of ADR 0074.
- **The route input of a failed check says when the same check failed before on the same tree**, with the line "Step <check> failed before on the same tree.", by the count of ADR 1415 (the check's own attempts that finished failed, not retryable, with readings, on the commit the attempt started at). The engine's rule and the input read it from one function, so they cannot differ. The prompt's line stays and says that line is how he sees it.

## Consequences
- A refused first round then the Gauger's round then a `done` with no commit stops the batch as a divergence at once, not a round later at green.
- On a second failure of a check on the same tree the Cellarman sees why no finding came, and fixes the code or asks, as the prompt says.
- An existing Brewery has nothing to change by hand: the rule is the engine's, read from the batch's events.

## Alternatives considered
- **Drop the prompt's line.** He would still be asked to judge a failure with no way to tell a repeat from a first failure, and the divergence stop after his `not-this-changes` would stay a surprise. Naming the repeat costs one line of the input and one shared function.
- **Count only his latest round before the Gauger's.** A refused second round would then end the rule for a batch whose first round succeeded and left its code on the tree.
