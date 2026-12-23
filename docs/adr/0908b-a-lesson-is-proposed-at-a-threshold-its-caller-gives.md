# 0908b. A lesson is proposed at a threshold its caller gives

Date: 2026-12-08 · Status: Accepted · Amended by [2089b](2089b-a-learning-list-counts-the-batches-that-cite-a-proposal-with-its-own-counter.md)

## Context
`proposeRule` lived in `scripts/house-yeast/core.ts` with the count of 2 reviews written into it, and a flag `asked` that skipped the count.
`/brew-review`'s record was its only caller.
A second caller, a list of lessons that Foedrum itself counts, needs the same counter with another threshold, and `src/` cannot import from `scripts/`.

## Decision
- `proposeRule` and `formatRule` move to `src/brewers/house-yeast.ts`, beside the selection of rules.
- `proposeRule(candidates, lesson, threshold)` counts the distinct `review` values of a lesson and proposes it when their number reaches `threshold`.
- `/brew-review`'s record passes 2, or 1 with `--asked`; its texts do not change.
- `minReviews`, the threshold of the recurring report, stays in `scripts/house-yeast/core.ts`: it is a promotion count, not a proposal count.

## Consequences
- One counter for every caller; a caller sets its threshold and nothing else.
- Nothing changes for a person who records a lesson.

## Alternatives considered
- **A second counter in `src/`:** two copies of the rule for what counts as a review.
- **Keep the `asked` flag beside a threshold:** a threshold of 1 says the same, with one parameter less.
