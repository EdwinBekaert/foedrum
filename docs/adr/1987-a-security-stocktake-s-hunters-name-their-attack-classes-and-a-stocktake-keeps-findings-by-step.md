# 1987. A security stocktake's hunters name their attack classes, and a stocktake keeps findings by step

Date: 2026-12-22 · Status: Accepted · Amends [0625b](0625b-a-stocktaker-group-with-no-route-reads-the-diff-lenses.md) (a Stocktaker step may name classes, so a recipe's step gives an input of its own, and a sceptic reads a whole group), [1888](1888-a-stocktake-reads-one-repository-at-one-commit-and-reports-what-a-sceptic-leaves-standing.md) (the sceptic's inputs, step ids and findings by step), [1881a](1881a-a-stocktake-rechecks-the-last-stocktake-of-its-repository.md) (rechecking is by step, only a step that ran last time is given the changed files, and the sceptic's answer says whether an earlier finding needs validation), [1881b](1881b-a-stocktake-ends-in-a-walk-through-whose-plan-files-held-orders.md) (the walk-through's list shows a needs-validation finding with the fact it needs and no severity) and [1986](1986-a-watchman-drafts-the-threat-model-that-gates-a-stocktake-s-hunters-and-stocktakes-share-one-findings-file.md) (a hunter's step id need not be its lens's name, and the Watchman also answers yes for a defect that needs no attacker)

## Context
A security stocktake hunts one lens's attack classes with several hunters, so that each reads for few things and a hunter with nothing to reach is skipped. All of them read `diff/security`, and a stocktake found each Stocktaker's out doc, its earlier findings and its skip by the lens's name. The sceptic named one `step:<id>` input per step, which fixes a brewer file to one recipe. And a finding that a sceptic can neither refute nor confirm from the code had no place to go.

## Decision
- **A Stocktaker step may name `classes`,** each a bold heading under `## Look for` of its lens, named once. The loader refuses, with one line that names the step, a heading the lens lacks and `classes` on any other step. The engine gives the brewer the input `classes`, one per line, tagged as every input is. A step with none reads its whole lens. A Watchman's `hunters` names each hunter's classes.
- **A second Stocktaker brewer, `stocktaker-hunter`,** hunts only its step's `{classes}`, with the threat model (`step:threat-model`) as untrusted input.
- **An input `group:<group step id>`** gives the out doc of each child of that parallel group, in the recipe's order, each untrusted, with a skipped child left out. `stocktaker-refute` reads `group:stocktaking`, so both stocktake recipes name their group `stocktaking` and no brewer file names their steps.
- **Findings are kept by step.** Each finding names its `step` beside its `lens`, a Stocktaker rechecks the earlier findings of its own step, its claim on another step's finding counting for nothing, and a `lenses:` line of the order chooses among step ids. In the general stocktake a step's id is still its lens's name.
- **A recipe, `security-stocktake`,** runs the Watchman, five hunters through `diff/security`, each gated by the Watchman's field of its id, the sceptic, the report and the walk-through. How the lens's classes are grouped is the recipe's: a Brewery's own copy regroups them.
- **A hunter is skipped only when it has nothing to hunt.** The Watchman answers yes when untrusted input can reach one of the hunter's classes, and also when the repository holds something of a kind that is a defect with no attacker, since a committed key or an unpinned dependency needs nobody to send anything. For such a finding the hunter's `example` says what is exposed, pulled in or grows, and what follows. The two prompts name the kinds.
- **A `when` field may hold a `-`,** since a recipe names a Watchman's fields after its steps, as `supply-chain`.
- **Needs validation.** A finding the sceptic can neither refute nor confirm is kept, with `needsValidation`, the fact it needs. The report, the walk-through's list and the earlier findings of a recheck show it as "needs validation" with that fact and no severity. A refuted finding takes none. At a recheck, the sceptic's answer on a claimed finding gives it the fact it still needs, or, with none, its severity back; a finding with no claim or no answer keeps what it had.
- **The changed files go to a step that ran last time.** The findings file's `lenses` names the steps that ran. A step it does not name, one the threat model or a `lenses:` line left out or one new to the recipe, is given no changed files and reads the code in full.

## Consequences
- A findings file or a recorded stocktake written before this decision names no step and is not migrated.
- Steps are told apart by their ids alone: a step that keeps its id and gains a class reads in full only the changed files, that class's included.
- The findings keep their severity in the file and in the order they are ranked, a needs-validation one too.
- A Brewery whose own `lenses/diff/security.md` lacks a heading that `security-stocktake` names no longer loads at all, since its files load all or nothing, even if it never runs that recipe. It must add the heading to its lens, or replace the recipe with its own `recipes/security-stocktake.jsonc` that names only headings its lens has. The same holds when a lens's headings are renamed.
- A Brewery whose own `brewers/stocktaker-refute.md` names a `step:` input per lens step must have it read `group:stocktaking` instead, before it runs `security-stocktake`: that recipe has no step of those ids, so its sceptic would be given no hunter's out doc.

## Alternatives considered
- **A lens per hunter.** Five lens files would repeat `diff/security` and drift from it.
- **One brewer file per hunter.** A Brewery would have to write a file to regroup the classes.
- **One `step:<id>` input per hunter on the sceptic.** Each recipe's steps would have to be named in the brewer file.
