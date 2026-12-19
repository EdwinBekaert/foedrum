# 2004. The stop before a pull request asks about lens files only and names other text as not measured

Date: 2026-12-19 · Status: Accepted · Amends [1896](1896-a-change-of-text-and-code-stops-before-its-pull-request-and-may-hand-its-text-to-split-batch.md) (the stop asks about lens files only and hands over only those), [1932](1932-text-that-needs-the-code-of-its-own-change-is-not-recommended-for-evaluation.md) and [1964](1964-a-recipe-file-or-a-file-the-change-adds-needs-the-code-of-its-own-change.md) (the recommendation follows only the files the stop asks about)

## Context
ADR 1896 stops a batch whose change holds code and any text a model reads, and recommends handing that text to split-batch.
Split-batch has escaped cases for lens files only (`defaults/lenses/<name>.md`): for any other text its measure step says "no cases", and its write step edits the text with nothing to measure it against, while the order waits.

## Decision
- **One rule.** A file is measurable when it is text a model reads and a lens file (`isMeasured`, `src/checks/text-measure.ts`). The stop and the measure step both call it.
- **The stop.** It is asked only when the change holds a measurable file and also a file that is no text a model reads. The questions name the lens files, and `evaluate` takes only those off the branch.
- **Not measured.** The pull request's body names the changed text files that are not lens files under `## Text not measured`, whether the batch was asked or not. The list is read from the tip as the body is written, so a later round's files are named too. It names 20 files at most and counts the rest; each path is read for secrets and written in a code span.
- **Text that needs the code.** The recommendation of `no` still follows the files that need the code of the change, but only those the stop asks about. The rules of ADR 1932 and ADR 1964 mark brewer and recipe files, so none of them changes a recommendation now.

## Consequences
- An existing Brewery needs nothing to be configured: the change is in the engine only.
- A brewer file, recipe file, model map, house-yeast rule, skill or rule in a change with code stays on its branch and is judged by the review only.
- A lens file a person answered `no` for is not listed: the person chose not to have it measured.

## Alternatives considered
- **Ask about all text and only recommend `no` for the rest.** `evaluate` would still open an issue split-batch cannot measure.
- **Cases for other kinds of text.** There are none yet; a kind that gets cases joins `isMeasured`.
