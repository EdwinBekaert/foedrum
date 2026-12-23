# 2046. The escaped measure tastes through the changed lens and also measures planted samples

Date: 2026-12-20 · Status: Accepted · Amends [0672](0672-tasting-compare-escaped-tastes-the-defects-that-escaped-review-and-keeps-the-score-in-a-history.md) (a changed text's run tastes through more than `pint`'s Tasters, and a finding counts only at the defect's severity or higher), [1770](1770-an-order-of-text-a-model-reads-is-brewed-by-split-batch-which-measures-the-old-and-the-new-text.md) (which cases are measured, where they are read from, which files the batch may change and when a lens is not measured) and [1896](1896-a-change-of-text-and-code-stops-before-its-pull-request-and-may-hand-its-text-to-split-batch.md) (a planted sample beside a lens is no code) · Amended by [2091c](2091c-the-escaped-measure-blames-a-lens-only-when-a-taster-read-it.md) and [2144](2144-the-escaped-measure-asks-per-case-whether-a-lens-was-read.md)

## Context
The escaped measure tasted as `pint` ships, whose four Tasters do not include `diff/test-design`, so a new text of that lens was never read and the step still blamed it for finding no defect.
Its cases were only the escaped cases keyed to the changed lens, though none may hold the kind of defect the change is about, and a finding on the right line counted however severe it was called.

## Decision
- **A changed text's run** (`--texts`) brews `pint`'s Tasters as they ship and a Taster of its own for every other diff lens the keys of its cases name. A run by hand without `--texts` tastes as `pint` ships.
- **A changed lens that ran in no run of the new text is not measured:** its defects are left out and the report says so. When no changed lens ran, nothing is measured, the step succeeds and the batch does not go back to the Scrivener.
- **Planted samples are cases too:** beside the escaped cases, the step measures each sample under `tasting-room/lenses/` that the change edits or a changed text names by its path, whatever lens its key names. A sample is measurable when it has `key.json` and `order.md` beside its patches; the script commits the patches in order, the first as the base. A sample with neither stays a by-hand sample.
- **A key's defect has a `severity`,** and a finding of a lower one does not find it. A key may list `noFinding` lines, and the report names each one a version put a finding on.
- **The cases and samples are read from the batch's worktree** (`--room`); the commits of the escaped cases stay those of the checkout.
- **A change of text may add or change files under `tasting-room/lenses/`,** at the path check of `measure` and at the question a mixed change is asked.

## Consequences
- Every key holds a `severity`; the keys that existed take `minor`, which any finding meets, so their scores compare with the history.
- A changed text's run costs one more Taster per run for each lens `pint` does not ship.
- The scratch Brewery's script reads a sample's files, which the batch wrote, on the host: `git am` applies its patches in a new repository in the run's scratch folder.
- The old text's records are kept per batch and start commit, so a sample the Scrivener edits between two rounds keeps its old runs.

## Alternatives considered
- **A `case.json` of commits for a sample.** The commits would have to be in the checkout the script runs from, which a sample the batch adds is not.
- **Only the changed lens's Taster.** The other Tasters' findings count too, so the measure would no longer say what `pint` finds with the new text.
