# 1987. A security stocktake's hunters name their attack classes, and a stocktake keeps findings by step

Date: 2026-12-22 · Status: Accepted · Amends [0625b](0625b-a-stocktaker-group-with-no-route-reads-the-diff-lenses.md) (a Stocktaker step may name classes, so a recipe's step gives an input of its own, and a sceptic reads a whole group), [1888](1888-a-stocktake-reads-one-repository-at-one-commit-and-reports-what-a-sceptic-leaves-standing.md) (the sceptic's inputs, step ids and findings by step), [1881a](1881a-a-stocktake-rechecks-the-last-stocktake-of-its-repository.md) (rechecking is by step) and [1986](1986-a-watchman-drafts-the-threat-model-that-gates-a-stocktake-s-hunters-and-stocktakes-share-one-findings-file.md) (a hunter's step id need not be its lens's name)

## Context
A security stocktake hunts one lens's attack classes with several hunters, so that each reads for few things and a hunter with nothing to reach is skipped. All of them read `diff/security`, and a stocktake found each Stocktaker's out doc, its earlier findings and its skip by the lens's name. The sceptic named one `step:<id>` input per step, which fixes a brewer file to one recipe. And a finding that a sceptic can neither refute nor confirm from the code had no place to go.

## Decision
- **A Stocktaker step may name `classes`,** each a bold heading under `## Look for` of its lens, named once. The loader refuses, with one line that names the step, a heading the lens lacks and `classes` on any other step. The engine gives the brewer the input `classes`, one per line, tagged as every input is. A step with none reads its whole lens. A Watchman's `hunters` names each hunter's classes.
- **A second Stocktaker brewer, `stocktaker-hunter`,** hunts only its step's `{classes}`, with the threat model (`step:threat-model`) as untrusted input.
- **An input `group:<group step id>`** gives the out doc of each child of that parallel group, in the recipe's order, each untrusted, with a skipped child left out. `stocktaker-refute` reads `group:stocktaking`, so both stocktake recipes name their group `stocktaking` and no brewer file names their steps.
- **Findings are kept by step.** Each finding names its `step` beside its `lens`, a Stocktaker rechecks the earlier findings of its own step, and a `lenses:` line of the order chooses among step ids. In the general stocktake a step's id is still its lens's name.
- **A recipe, `security-stocktake`,** runs the Watchman, five hunters through `diff/security`, each gated by the Watchman's field of its id, the sceptic, the report and the walk-through. How the lens's classes are grouped is the recipe's: a Brewery's own copy regroups them.
- **A `when` field may hold a `-`,** since a recipe names a Watchman's fields after its steps, as `supply-chain`.
- **Needs validation.** A finding the sceptic can neither refute nor confirm is kept, with `needsValidation`, the fact it needs. The report shows it as "needs validation" with that fact and no severity. A refuted finding takes none.

## Consequences
- A findings file or a recorded stocktake written before this decision names no step and is not migrated.
- A step that did not run in the last stocktake, a regrouped one included, has no earlier finding to recheck. It is still given the changed files, so it reads in full only those: a hunter the threat model turns on for the first time does not read the unchanged code in full.
- The findings keep their severity in the file and in the order they are ranked, a needs-validation one too.
- A lens whose headings are renamed fails the load of a recipe that names one of them.

## Alternatives considered
- **A lens per hunter.** Five lens files would repeat `diff/security` and drift from it.
- **One brewer file per hunter.** A Brewery would have to write a file to regroup the classes.
- **One `step:<id>` input per hunter on the sceptic.** Each recipe's steps would have to be named in the brewer file.
