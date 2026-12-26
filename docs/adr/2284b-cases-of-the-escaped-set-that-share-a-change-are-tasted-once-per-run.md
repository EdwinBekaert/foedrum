# 2284b. Cases of the escaped set that share a change are tasted once per run

Date: 2026-12-26 · Status: Accepted · Amends [0672](0672-tasting-compare-escaped-tastes-the-defects-that-escaped-review-and-keeps-the-score-in-a-history.md) (a run by hand brews a change once, not each case's head, and scores it against the keys of all its cases)

## Context
Several cases of `escaped/` can be defects of one change: the four cases of #1236 share their start and head.
Each case was brewed on its own, so that change was tasted four times, and each tasting counted only its own case's defect.

## Decision
- **In a run by hand, the cases whose `case.json` names the same `start` and `head` are one tasting,** named by the first of them, and its findings are scored against the defects of all of them.
  Cases that share a start or a head but not both stay apart.
- **A changed text's run keeps one tasting per case:** its measure reads the records by case ([ADR 1770](1770-an-order-of-text-a-model-reads-is-brewed-by-split-batch-which-measures-the-old-and-the-new-text.md)).

## Consequences
- A run by hand spends no tokens on tasting a change twice, and a finding on another case's defect of the same change counts.
- A case that names its commits as another prefix than the case it shares them with is tasted apart.

## Existing Brewery
Nothing by hand: this is a script of Foedrum's own repository.

## Alternatives considered
- **One folder per change, with one key for all its defects:** a case is how a changed text's measure picks what to brew, by the lens of its defects, and a folder per defect keeps that.
