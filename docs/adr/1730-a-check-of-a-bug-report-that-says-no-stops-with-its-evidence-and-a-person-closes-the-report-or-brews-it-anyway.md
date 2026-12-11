# 1730. A check of a bug report that says no stops with its evidence, and a person closes the report or brews it anyway

Date: 2026-12-11 · Status: Accepted · Amends [0908a](0908a-a-learning-batch-lists-proposed-rules-and-guidance-changes-a-person-accepts-by-number.md) and [0232](0232-foedrum-mash-routes-an-issue-to-the-innkeeper-whose-question-the-answer-chooses-the-recipe-by.md) (a third kind of `chooses`), [1752](1752-a-step-whose-answer-a-person-gives-is-no-child-of-a-parallel-group.md) (the step is no child of a group) and [0050](0050-the-intake-of-target-repository-issues.md) and [1717](1717-a-split-order-s-release-closes-its-target-issue-once-every-sub-order-merged.md) (what closes the target issue)

## Context
A step's brewer can make a person's answer decide what happens next in two ways: `chooses: "recipe"` restarts the batch on a recipe, and `chooses: "proposals"` records the numbers accepted and goes on to the step after.
Nothing lets a check of a bug report say that the report does not stand, with what shows it, and let a person close the report or go on.
A recipe that opens a pull request goes on tap only with it, so a batch that ends with no change has no end of its own.
Decided with the maintainer on 10 December: a check that says no stops with its evidence, one answer comments on the report and closes it, the other brews anyway, and nothing is public without a person.

## Decision
- **A third kind, `chooses: "verdict"`,** on a brewer step whose brewer answers with the out doc schema `infectionVerdict`, required there and refused anywhere else, as for the other two. Like them it is no child of a parallel group, and a recipe with such a step is still one a person may choose.
- **The schema.** `done` when the report looks like a real bug; or `needs_input` with exactly one question whose options are `close` and `brew`, each once, a `verdict` (`not_a_bug`, `duplicate`, `fixed_on_main`, `fixed_in_pull_request`, `not_reproducible`) and its `evidence`: one to ten lines, each one line of at most 300 characters. The engine keeps the verdict and the evidence on the stored question. Anything else fails the attempt retryably, naming what is wrong.
- **`foedrum answer <n> brew [--note "<text>"]`** goes on to the step after, as an accepted proposal does, and gives that step's attempt the note. As at a rewind (ADR 0470), a note is refused when the step after is a check step or an action, or there is none: no brewer would read it.
- **`foedrum answer <n> close`** takes no note. It records `closed` with the verdict and the evidence on the answer and puts the batch on tap with no pull request, whatever the recipe's `openPullRequest` says. On a batch that is no claimed order, which has no report to close, it is refused with `foedrum cancel <n>` to type instead, as it is while the batch has a pull request it opened (a rewind from a failed pull request back to the check), which a close would leave open and unwatched against a closed report: `brew` or `cancel` are the lines to type. Any other word is refused with both lines to type.
- **The release of a claimed batch that was closed** comments the verdict and each line of its evidence on the report, as text with secrets left out (a full commit hash is shown by its first twelve characters, since no commit is known there to tell it from a key), then closes the report (`release.target`) and its Brewery issue (`release.order`), and deletes the claim ref last, each once through the ledger, so a serve stopped between them finishes the rest.
- **The stop reads in plain words** on `foedrum stuck`, the status comment, serve's line and `foedrum --help`: the verdict, each line of the evidence, and the two lines to type. `foedrum status` shows the batch as closed by its verdict, with who answered.
- `plainWithin` moves to its own module, so that the release shows model text as text without importing the status comment.

## Consequences
- `batch.stuck`'s `needs_input` reason gains `choosesVerdict`, a question gains `verdict` and `evidence`, and `batch.resumed` gains `closed`, which only an answer takes (`schemas/event.json`, `schemas/step-outcome.json`, `schemas/recipe.json`). No older log is read: nothing is kept for data written before this record, as before the first publish.
- A batch closed this way keeps the branch of a step that committed (ADR 0084); only the report and the order are closed.
- A person who wants the batch to end for any other reason cancels it, as before.
