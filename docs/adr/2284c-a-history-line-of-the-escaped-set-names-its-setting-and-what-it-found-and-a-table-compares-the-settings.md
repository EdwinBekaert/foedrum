# 2284c. A history line of the escaped set names its setting and what it found, and a table compares the settings

Date: 2026-12-26 · Status: Accepted · Amends [0672](0672-tasting-compare-escaped-tastes-the-defects-that-escaped-review-and-keeps-the-score-in-a-history.md) (a line of the history holds more, and the first lines are runs of a changed script)

## Context
A line of `tasting-room/escaped/history.jsonl` was to hold no effort and no list of the defects found, so it could not say what two settings differ in.
No run by hand had been kept: the file did not exist.

## Decision
- **A line also holds** `effort` (the one given, or `shipped`), `claudeVersion` (those the Tasters' sessions reported, empty when none did), `foundIds` (the ids of the defects found) and `others` (the findings on no defect of the change tasted).
  The script writes every field on every line.
- **The history starts with the runs of 25 December,** made with a changed copy of the script and marked `"script": "changed"`.
  They hold the scores and the settings only: no commit, ids, other findings, tokens or wall time.
- **After it adds its lines, a run prints a table of the history:** a row per model, effort and number of defects in the set, with the defects found in each run, and the means of the other findings, tokens and time.
  A column shows `-` when no line of the row kept it.

## Consequences
- A set that grows gets rows of its own, since scores of sets of different sizes do not compare.
- A row can mix runs of different commits and Claude Code versions, and of different cases when two choices of `--cases` hold as many defects; each line keeps its commit and version, the changed script's lines no commit.
- A dry run's table is that of its own history file under `.foedrum/tmp/tasting-compare/`.

## Existing Brewery
Nothing by hand: this is a script of Foedrum's own repository.

## Alternatives considered
- **Leaving the 25 December scores out of the history:** they stay on [Claude 5.6](../design/claude-5-6.md), but no later run would stand beside them in the table.
- **Optional fields for every line:** only the changed script's runs lack them, so they are a form of their own and a run of the script cannot leave a field out.
