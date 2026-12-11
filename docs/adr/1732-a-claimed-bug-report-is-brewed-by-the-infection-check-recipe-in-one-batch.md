# 1732. A claimed bug report is brewed by the infection check recipe in one batch

Date: 2026-12-11 · Status: Accepted · Amends [0013](0013-single-repo-sub-orders-bottles-and-releases.md) and [0043](0043-target-repository-issues-as-a-work-queue-claimed-by-a-ref.md) (a bug report is no longer a triage source that Foedrum never assigns, labels or closes)

## Context
[ADR 0013](0013-single-repo-sub-orders-bottles-and-releases.md) says target-repository issues are only a triage source, and [ADR 0043](0043-target-repository-issues-as-a-work-queue-claimed-by-a-ref.md) kept that for the issues that are not claimed: Foedrum reads them and writes findings as Brewery orders, and never assigns, labels or closes anything there.
No recipe, brewer or step ever did that triage: the Infection check and the Microbiologist were names in the design pages only.
Meanwhile a claimed issue is assigned, labelled and closed by its pull request, and a check of a bug report that says no can stop with its evidence for a person to close ([ADR 1730](1730-a-check-of-a-bug-report-that-says-no-stops-with-its-evidence-and-a-person-closes-the-report-or-brews-it-anyway.md)).
Decided with the maintainer on 10 December: a claimed bug report is claimed as any issue is, and one pipeline does the rest.

## Decision
- **A claimed bug report is claimed as any issue is:** assigned, labelled and given its Brewery issue. The Innkeeper routes it like any claim, and a `recipe:infection-check` label forces the recipe. "Triage source" leaves the glossary and the design pages.
- **The recipe `infection-check`, of type `brew`,** is one batch: Nip's survey and map; `validate`, the Microbiologist's read-only check of the report on the latest main, which chooses a verdict ([ADR 1730](1730-a-check-of-a-bug-report-that-says-no-stops-with-its-evidence-and-a-person-closes-the-report-or-brews-it-anyway.md)); `triage`, the Microbiologist's failing test and its root cause at file and line, with no fix; a red proof of that test; the test-design Taster; Cellarman; and Nip's Finer, green, four Tasters and pull request, which closes the report.
- **Two stops, and two rounds back.** A verdict at `validate` waits for a person, who closes the report or brews it anyway. A `triage` that finds no failing test ends blocked with findings and goes back to `validate` once, which then asks `not_reproducible` with what was tried; a second such end leaves the batch Stuck. A red proof that fails, and the Taster of the tests, go back to `triage`.
- **The Cellarman reads the Microbiologist's out doc** as a second tests input, from `step:triage`, left out of recipes with no such step ([ADR 0305](0305-a-step-input-of-a-step-the-recipe-lacks-is-left-out.md)). Its tests are the specification, and the fix is the smallest change that makes them pass, never a refactor.
- **Guidance.** The recipe is offered for a report that something is wrong that nobody has confirmed, not for a change whose cause is known, and Nip's and Deep-brew's `notWhen` send such a report to it.
- **The sanitize checks are future work:** when #1727 merges, a claimed issue that looks like it holds a secret stops; when #1729 merges, a stranger's text is sanitized before anything reads it. Neither has code yet. Until they come, the brewers read a bug report as untrusted input.

## Consequences
- The Microbiologist is two brewers, `microbiologist-validate` and `microbiologist-reproduce`, both on the `strong` level at `moderate` effort.
- Nothing is kept for data written before this record, as before the first publish.
- An existing Brewery need change nothing by hand: the recipe and the two brewers are defaults, which load on their own. A Brewery with its own Cellarman file gets no `step:triage` input until it adds one.
- A report closed by its verdict ends with no pull request and no change in the target repository but its comment, its close and the release of its claim.
