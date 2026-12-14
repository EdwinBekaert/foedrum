# 0542. The status comment lists the innkeep step first, links a failed step's report, and a Taster's report lists its findings

Date: 2026-12-04 · Status: Accepted · Amends [0261](0261-the-status-path-says-why-a-failed-attempt-failed-and-what-answered-a-question.md) (the step line of a step whose answer chose the recipe, and of a failed attempt), [0275](0275-a-finished-plan-waits-stuck-for-its-review-and-every-comment-links-the-doc-it-sums-up.md) (which step lines link their out doc), [0103](0103-out-docs-reach-the-state-branch-through-the-store.md) and [0378](0378-out-doc-lines-that-look-like-secrets-stay-off-the-state-branch-and-a-push-refused-for-one-stops-the-engine.md) (a Taster's out doc on the state branch is no longer only the text as it was, less its secret lines) · Amended by [1756](1756-a-taster-s-report-gives-no-numbers-a-fix-under-claude-is-refused-and-next-gives-the-forms-its-options-give.md)

## Context
The status comment's step list read three ways that hid what happened (#1391):
- The innkeep step runs before the recipe is chosen, and no recipe lists it, so it came after the recipe's steps and after `open-pull-request`.
- A succeeded step's line links its out doc, and a failed step's line did not, although the attempt's out doc is on the state branch.
- A Taster's findings sit in the out doc's frontmatter as one JSON line each, so a reader who opens the linked report does not read them as text.

## Decision
- The step whose answer chose the recipe (`recipe.askedBy`, set only when a person chose it at a question) is listed first, when the batch has it; then the recipe's steps in the recipe's order, then the steps the recipe no longer lists. A later choice of a person with no question of its own (`foedrum recipe`) keeps that step on the recipe it makes. A recipe chosen by a label or the router has no such step, so its list is as it was.
- A failed attempt whose runner read an out doc says so on its `step.finished` (`outDoc: true`), and its line ends `, its report: <file>` with the link a succeeded step's line has. The mark is set before the out doc is kept, so an out doc the store could not keep leaves a link to a file the state branch does not have. A failed attempt without one gets no link.
- When the engine writes a Taster's out doc to the state branch, it adds `## Findings` after the text, one numbered line per finding in the out doc's order, the order `foedrum answer` numbers them in for a Taster alone: its place and severity as the status comment says them, then ` — ` and its `why`, on one line, with a text that looks like a secret (a full commit hash excepted, as in [0378](0378-out-doc-lines-that-look-like-secrets-stay-off-the-state-branch-and-a-push-refused-for-one-stops-the-engine.md)) left out of the line it is in. The numbers restart at 1 in each out doc, since the engine writes one out doc at a time: for a parallel group of Tasters `foedrum answer` numbers the open findings of all its children in one list, so a child's report matches only for the first child. An out doc that is no Taster's, one that does not read, and one without findings is written as it was.

Rejected:
- Reading a failed step's out doc from its reason: a reason is free text.
- A list in the Taster's own body: the model would write the engine's numbering, and a body check would fail a finished review for its wording.
- A new event for the out doc: the `step.finished` is the record of the attempt's end.

## Consequences
- `step.finished` gains an optional `outDoc` (an attempt of an older log has none, and its failed line has no link).
- A Taster's report on the state branch is a little longer.
