# 2284. The escaped set is tasted on any model and effort, and tells good levels apart

Date: 2026-12-26 · Status: Accepted · Amends [0672](0672-tasting-compare-escaped-tastes-the-defects-that-escaped-review-and-keeps-the-score-in-a-history.md) (`--escaped` can run its Tasters on a given model and effort, and keeps each setting's records apart)

## Context
`--escaped` tasted with `pint`'s Tasters as they ship and refused `--model` and `--effort`, so it could not say which model and effort review best.
The easier sets no longer say that: on 25 December Sonnet 5.6 at `moderate` found all 7 planted defects of `seeded/` and named the main defect of #867's real head in 3 of 3 runs, and found 67 of 132 on the escaped defects ([Claude 5.6](../design/claude-5-6.md)).
The runs of that day on five settings used a changed copy of the script.

## Decision
- **`node scripts/tasting-compare.ts --escaped --model <level or id> --effort <effort>` runs every Taster step on that model and effort,** over what a step names itself.
  The options are checked and the model is mapped as for the seeded comparison ([ADR 0405](0405-the-seeded-comparison-tastes-on-a-given-model-and-effort.md)): both together, and an id as `strong` in the run's `models.jsonc`.
  Without them the set is tasted as `pint` ships.
  A changed text's run takes them too.
- **A Taster on another model than the one asked stops the run:** the family of a level, or the id given, and without `--model` the family `pint` ships.
- **Each setting keeps its records apart,** under `escaped/<model>-<effort>/<commit>/`, or `escaped-text/<folder>/<model>-<effort>/` for a changed text, so settings can run side by side.
  A run without the options keeps the folders it had.
- **Which set says which of two Taster levels is better:** `seeded/` shows that a level is worse, when it misses a planted defect, and `escaped/` tells good levels apart.

## Consequences
- A setting is measured with a command line, with no changed copy of the script.
- Every setting's runs go to the one history, so one table compares them ([2284c](2284c-a-history-line-of-the-escaped-set-names-its-setting-and-what-it-found-and-a-table-compares-the-settings.md)).

## Existing Brewery
Nothing by hand: this is a script of Foedrum's own repository, run by hand, and no Brewery file changes.

## Alternatives considered
- **No stop on another model, as the seeded comparison does** (ADR 0405): a run of this set adds its score to a tracked history, where a run on the wrong model would stay as a setting's score.
