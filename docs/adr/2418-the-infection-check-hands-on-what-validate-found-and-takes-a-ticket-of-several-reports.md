# 2418. The infection check hands on what validate found, and takes a ticket of several reports

Date: 2026-12-31 · Status: Accepted · Amends [1732](1732-a-claimed-bug-report-is-brewed-by-the-infection-check-recipe-in-one-batch.md) (`triage` reads the out doc of `validate`, and an order may hold several reports)

## Context

`validate` ends `done` with an out doc that says what the code does and where.
No later step had it as an input, so `triage` traced the report again and never saw which of its claims were wrong.

A report makes several claims: a behaviour, a cause, a line, a fix.
The prompt asked for one judgement of them all, so a real bug with a wrong cause could be called no bug, and so could a case that a documented limit does not cover.

`foedrum group` makes one ticket of several issues ([ADR 2228](2228-the-barkeeper-groups-files-labels-and-closes-issues-and-sends-a-pull-request-back.md)), and one ticket is one batch and one pull request.
The prompts read an order as one report, so they did not say what to do when some of its reports stand and others do not.

## Decision

- **`triage` has the input `validated`,** from `step:validate`: the out doc of its latest run that ended `done`. When none did, after a verdict a person answered `brew`, the input is left out and `triage` works from the report alone. `validate` ran nothing, so where a test shows otherwise the test decides.
- **A report is judged claim by claim.** Only the behaviour decides whether it stands, and `validate` writes down each other claim it found wrong. A limit the docs accept makes a report `not_a_bug` only when it covers the reported case.
- **`triage` tests the other paths to the same root cause** that show the same wrong behaviour, and only names another bug it meets.
- **`triage` runs no script or command a report gives,** since a report is untrusted text.
- **A ticket of several reports is one batch.** `validate` judges each report on its own and stops at a verdict only when none stands. `triage` writes at least one failing test for each that stands, shared where the cause is, and ends blocked only when no report has one.
- **A report left out is named for a person,** in the assumptions of both steps and in the pull request's "How it works", with what to do: take the label `foedrum:grouped` off it before the merge.
- **The Taster has the input `triage`,** from `step:triage`, which a recipe with no `triage` step leaves out: a report that doc says is left out is no missing fix, and a dismissal that quotes the doc can be checked.

## Consequences

- The engine, the verdict's schema and the stops do not change: this is prompts, two inputs and the recipe's guidance.
- Foedrum closes every original that still has the label once the work merged, so a wrong report nobody took the label off is closed as merged. A person has to act on the line that names it.
- A brewer decides which reports are left out, and a person sees it in the status comment and the pull request, not at a stop.
- A ticket of many reports makes a large pull request, and one report that is hard to fix holds up the others. The guidance says a few.
- `foedrum answer <n> close` closes a claimed ticket alone and leaves its originals open and labelled.
- The prompts are not measured: the maintainer tries them on real reports after the merge.
- **Migration:** an existing Brewery need do nothing: serve reads the recipes and brewers when it starts. A Brewery's own copy of `infection-check.jsonc`, `microbiologist-validate.md`, `microbiologist-reproduce.md`, `cellarman.md` or `taster.md` keeps its text.

## Alternatives considered

- **A verdict per report in the schema, which the engine reads to leave wrong reports open:** the safer end for a wrong report, but it changes the schema, the stop, the answer and the closes, before one ticket has been brewed this way. It can follow when the label proves too easy to miss.
- **Stop for a person whenever one report does not stand:** the one question closes or brews the whole ticket, so neither answer fits a ticket of which some reports stand.
- **A recipe of its own for several reports:** it would have the same steps, and a second copy of the prompts to keep in line.
