# 1798g. A Gauger or Cellarman round that commits nothing ends done

Date: 2026-12-13 · Status: Accepted · Amends [0074](0074-git-commit-grants-fixed-git-rules-and-done-needs-a-commit.md) (a `done` of a Gauger or a Cellarman needs a commit), [0297](0297-the-red-proof-reads-a-test-map-only-and-a-test-first-batch-with-none-is-stuck-before-its-first-step.md) (a Gauger a failed red proof sent back that ends `done` with no commit is a divergence), [1415](1415-a-cellarman-round-with-no-commit-goes-on-after-a-gauger-round-that-committed-and-after-a-failure-he-judged-not-in-the-code.md) (his round with no commit goes on in two rounds only) and [1469](1469-a-cellarman-round-after-the-gauger-needs-a-round-of-his-that-succeeded-and-a-repeated-check-failure-is-named-in-his-input.md) (it needs a round of his that succeeded)

## Context
A Gauger round that starts on code (ADR 1798b) may find its tests already there, and a Cellarman's code may already pass the Gauger's test, so a round with nothing to commit is a round of work done.
Stopping the batch on a divergence for it made a person end it by hand, though the red proof after the Gauger and the quick checks on the Cellarman's tip judge what it left.

## Decision
- A `done` with no commit succeeds for the Gauger in every round of his, and for the Cellarman in a round no route brought back or one a check's first failure did, the plan's limits carrying `mayCommitNothing`. A `fixed` disposition with no commit stops, since it contradicts the round. A Cellarman round a findings route or a repeated failure brought back answers its findings as ADR 1415 says or commits. Every other brewer that produces commits keeps the divergence of ADR 0074, and a count git could not make or a rewritten start commit still stops the batch.
- A Cellarman round that commits nothing runs the repository's quick checks on the tip of his branch, as the checks before a brewer's end run on a round with commits. A check that fails there keeps today's stop, the divergence, and is not sent back, since he has no commit of his own to fix; the failed check's reading goes to the attempt's receipt.
- The Gauger's and the Cellarman's prompts say to end `done` with no commit when the order is clear and the work is already in place, and `blocked` as `unchanged` when a person has to look at the order again.

## Consequences
- Code: `doneWithCommits` and `noCommitStop` in `src/engine/brewer-runner.ts`, the limits in `src/brewers/attempt-plans.ts`, and `checkedBeforeEnd` in `src/brewers/claude-runner.ts`. With no commit git lists no changed file, so lint and format, when their line takes files, have no file to read; a line that takes none runs on the whole tree.
- Prompts: `defaults/brewers/gauger.md` and `defaults/brewers/cellarman.md`. An existing Brewery that keeps its own copy of either prompt changes the line on `Nothing to change` by hand, or its brewer still ends `blocked` where it could end `done`.
- Design: [how a brewer runs](../design/recipes/how-a-brewer-runs.md), [tasting](../design/recipes/tasting.md) and [brewers](../design/recipes/brewers.md).
