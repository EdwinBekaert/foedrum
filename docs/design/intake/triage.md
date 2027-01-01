# Bug reports: the infection check

**A bug report** in a target repository is claimed as any issue is: the Brewery assigns it, labels it `foedrum:claimed` and opens its Brewery issue ([target-repository issues](target-issues.md)).
The Innkeeper routes it like any claimed order, and a `recipe:infection-check` label on the Brewery issue forces the recipe ([routing](routing.md), [ADR 1732](../../adr/1732-a-claimed-bug-report-is-brewed-by-the-infection-check-recipe-in-one-batch.md)).
The Innkeeper's text, and Pint's and Deep-brew's guidance, send a report nobody has confirmed to it, and the Infection check's own says it is not for a change whose cause is known.
Whatever the Innkeeper suggests, its question always offers it, unless the Brewery [turned it off](../recipes/configuration.md#turning-a-file-off): the engine adds a recipe with a verdict step to the options when the model left it out ([ADR 1996a](../../adr/1996a-an-unconfirmed-bug-report-is-suggested-infection-check-and-a-verdict-recipe-is-always-offered.md), [ADR 2269a](../../adr/2269a-a-brewery-can-turn-off-a-recipe-brewer-or-lens-in-foedrum-jsonc.md)).
The report's text is written by someone else: the brewers read it as untrusted input.
A claimed issue's text is checked before any step reads it: one that looks like it holds a secret stops first, Stuck `sanitize` (#1727, [ADR 1727](../../adr/1727-a-claimed-issue-s-text-is-scanned-for-secrets-before-any-brewer-reads-it.md), described in [target issues](target-issues.md)).
What is left is cleaned next (#1729, [ADR 1729](../../adr/1729-the-sanitizer-cleans-a-claimed-issue-s-text-of-what-is-aimed-at-an-ai-agent-and-foedrum-edits-it.md)): the sanitizer brewer takes the text aimed at an AI agent out of every part, whoever wrote it, Foedrum edits the part on GitHub, and the batch stops to show the lines before and after.

One batch does it all, in the recipe `infection-check` (`defaults/recipes/infection-check.jsonc`):

```mermaid
flowchart TD
  map["map"] --> validate["validate"]
  validate -->|"the report is right"| triage["triage"]
  validate -->|"a verdict"| stop["a person answers close or brew"]
  stop -->|"close"| closed["comment, close the report, on tap"]
  stop -->|"brew"| triage
  triage -->|"no test fails"| validate
  triage --> red["red: the test fails"]
  red --> implement["implement: the smallest fix"]
  implement --> green["green, taste, pull request"]
```

- **`validate`** is the Microbiologist, read-only, on the latest main in its worktree.
  It ends `done` when the report is right about what the code does, and its out doc's body says where, and which of the report's other claims (its cause, its line, its fix) are wrong.
  Otherwise it ends with a verdict and its evidence: `not_a_bug` (the code does what its docs say), `fixed_on_main` (the file and line on main that handles it), `duplicate` (of an older order, never a newer one, named in the evidence), `fixed_in_pull_request` (an open pull request fixes it, its patch read) or `not_reproducible`.
  It judges a duplicate and a fix in an open pull request from two lists the engine gives it, the Brewery's other orders of the repository and the repository's open pull requests opened by a login in `users`, never from the repository's other issues; a duplicate across two Breweries is an accepted gap ([ADR 1733](../../adr/1733-a-brewer-reads-the-breweries-other-orders-and-the-open-pull-requests-of-the-orders-repository.md)).
- **`triage`** is the Microbiologist again, writing the test that fails on the latest main as the report describes and naming the root cause at its file and line; it writes no fix.
  It reads the out doc of `validate`'s latest run that ended `done`; when none did, after a verdict answered `brew`, it works from the report alone.
  When no test fails it ends blocked with findings that say what it tried, and the batch goes back to `validate` once, which then asks `not_reproducible` with what was tried.
- **`red`** proves the test fails, `taste-tests` reads it before any code, and `implement`, the Cellarman, makes it pass with the smallest change, never a refactor.
  Then the Finer, green, the four Tasters and the pull request follow as in Pint, and the pull request closes the report.

**Several reports in one batch.** `foedrum group` opens one ticket from several issues of one repository ([commands](../humans/commands.md)), and the infection check brews that ticket as one batch with one pull request ([ADR 2418](../../adr/2418-the-infection-check-hands-on-what-validate-found-and-takes-a-ticket-of-several-reports.md)).
`validate` judges each report on its own and goes on when at least one stands, so its verdict stop is only for a ticket none of whose reports stands.
`triage` writes at least one failing test for each report that stands, and ends blocked only when no report has one.
A report left out is named in the two steps' assumptions, and in the pull request's "How it works".
The status comment shows each such assumption first, never under its "and N more": it knows one by the label `foedrum:grouped` in it.
When `triage` then finds no failing test for the others and a person answers `brew`, the report stays out, which the verdict's evidence and question say.
Every Taster reads the out doc of `triage` as the input `triage`, so it does not ask for that report's fix and can check a dismissal that quotes the doc.
A person takes the label `foedrum:grouped` off it before the merge: Foedrum closes every original that still has the label once the work merged, a wrong one too, since the engine keeps no verdict per report.
`foedrum answer <n> close` on a claimed ticket closes the ticket alone, and leaves its originals open and labelled.

The recipe has two stops.
A verdict stops the batch at `validate` with its evidence, and nothing is public without a person: `foedrum answer <n> close` comments the verdict and its evidence on the report, closes it and its Brewery issue, and puts the batch on tap with no pull request; `foedrum answer <n> brew` goes on to `triage` ([ADR 1730](../../adr/1730-a-check-of-a-bug-report-that-says-no-stops-with-its-evidence-and-a-person-closes-the-report-or-brews-it-anyway.md)).
A `triage` that finds no failing test a second time leaves the batch Stuck with its findings, for a person to answer.
