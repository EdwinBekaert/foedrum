# 0971. A documentation step at the end of the build writes the docs the change made stale

Date: 2026-12-19 · Status: Accepted · Extends [0274](0274-the-red-proof-reads-line-coverage-of-the-change-and-a-test-map-not-test-names.md) (what the test map says) and [0298](0298-the-maltster-s-survey-ends-without-a-session-for-a-fresh-map-and-its-check-sends-a-disagreement-back-once.md) (when the survey runs and when its check runs nothing) · Amended by [2089](2089-a-commit-that-credits-claude-fails-the-attempt-and-the-readings-its-reviews-found-loose-are-tightened.md), [2107](2107-a-person-s-answers-are-the-batch-s-decisions-and-a-round-of-docs-findings-goes-to-the-docs-step.md) and [2107b](2107b-the-decisions-section-names-who-typed-each-entry-as-the-event-recorded-it.md)

## Context
The build recipes wrote code and tests and left the README, the design pages and the decision records to the Cellarman's own judgment.
A change could so merge with pages that describe the behaviour it replaced.
A step that writes documentation needs to know where a repository keeps it, and must be held to documentation: it runs after the checks that judge the code.

## Decision
- **The test map says where the docs are.** Its `docs` part is `"none"` or a closed object: `decisions`, the folder of the decision records when there is one, and `pages`, each with the `paths` globs of the doc files and the `describes` globs of what they describe.
- **The base's docs part governs.** The part read is the one of the map where the batch started, so a batch cannot widen what its own docs step may write; what a batch adds takes effect in the next one.
- **The survey proposes it.** A repository's map with no `docs` part is not fresh, so the Maltster runs, writes the part and says it was missing. A survey commit that changed only the docs part has nothing for the survey check to run.
- **The step.** The brewer `scrivener-docs` (`defaults/brewers/scrivener-docs.md`) reads the order, its plan entry, the map, the change and the pages whose `describes` the change matched, writes new decision records and brings those pages in line, and commits. It writes no pull request sections, and ends done with no commit when nothing is stale.
- **The guard.** `docsOnly` fails an attempt retryably, naming up to 10 paths, when its commits changed a path outside the base's docs part, or modified or deleted a file the decisions folder held.
- **The skip.** Before its session, a docs step that no route brought back is skipped when the base's map has no docs part, or when no path changed since the docs step last succeeded (else since the change started) matches a page's `describes`. The status comment says which.
- **The recipes.** `defaults/recipes/` deep-brew runs it after the mutants and before the final review; pint and infection-check after green and before their tasting; nip after green and before it opens the pull request.

## Consequences
- A repository's first batch after this change surveys once to propose the docs part, and its docs step skips until a person merges it.
- A Brewery whose own copy replaces one of these four recipes gets no docs step until it adds the step to its copy.
- A Brewery that keeps a repository's map (`"testMap": "brewery"`) adds the docs part to its `test-maps/<owner>/<name>.jsonc` by hand; `foedrum doctor` names such a map and the line to add.
- A batch that claimed a pull request reads no docs part, since its head is not the batch's own work, so its docs step skips.
- A change that alters behaviour and no page describes gets no decision record from this step: the step is skipped.

## Alternatives considered
- **Leaving the docs to the Cellarman**, as before: the brewer that writes the code is held by the tests, and nothing holds it to the pages.
- **A list of doc folders in `foedrum.jsonc`**: it says nothing about which page describes which code, so every batch would run a session to find out.
