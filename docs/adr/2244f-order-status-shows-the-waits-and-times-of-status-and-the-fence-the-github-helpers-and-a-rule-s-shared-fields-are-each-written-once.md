# 2244f. Order status shows the waits and times of status, and the fence, the GitHub helpers and a rule's shared fields are each written once

Date: 2026-12-26 · Status: Accepted · Extends [0295](0295-foedrum-status-order-shows-planning-tokens-apart-from-brewing-tokens.md) (what a row of `foedrum status <order>` shows) and [1399](1399-foedrum-status-counts-the-check-slots-as-the-driver-does-and-names-the-cap-serve-runs-with.md) (`foedrum status <order>` counts the check slots too)

## Context

`foedrum status <order>` built its rows with no clock and no check slots, so a row showed neither a wait for a check slot nor the times `foedrum status` showed for the same batch.
The length of a code fence was worked out in `src/engine/pull-request.ts`, in `base-check.ts` and in `evaluate-text.ts`.
Two of them spread every run of backticks into one call of `Math.max`, which throws for a text with more runs than a call takes arguments.
The GitHub modules each wrote the status check of an answer, the path of an issue and the check of a comment id where they needed them, and not every issue path checked its number.
The house-yeast rule schema wrote again the `kind`, `language` and `lens` of the lesson schema, the most parts of a sanitizer's out doc was a second 500, and two files wrote Foedrum's commit identity.

## Decision

- `foedrum status <order>` builds its rows with the clock and with the slots of `breweryCheckSlots` over the leased batches, as `foedrum status` does.
  It prints none of the lines `foedrum status` puts above its batches.
- `src/engine/code-fence.ts` holds the fence rule: `fenceAround` gives a fence of at least three backticks, longer than the longest run in the text, and `longestBacktickRun` finds that run by folding over the runs.
  `base-check.ts`, `evaluate-text.ts`, `pull-request.ts` and `leftovers.ts` take their fences from it.
  The mark around a path in inline code in `evaluate-text.ts` stays one backtick longer than the longest run in the path, with no least length of three.
- `src/github/answers.ts` holds `expect`, `issuePath` and `checkedCommentId`.
  A GitHub module builds the path of one issue with `issuePath`, which refuses a number that is not a positive integer before any request.
- `HouseYeastRule` takes `kind` from `RuleKind`, and `scope.language` and `scope.lens` from `RuleScope`.
  Its `globs` stay its own, with no limit of length or of lines.
- `MOST_SANITIZED_PARTS` is `MOST_CHECKED_PARTS`.
- `FOEDRUM_IDENTITY` in `src/workspace/clone-git.ts` is the name and email of the commits `branch-restore-git.ts` and `merge-tree-git.ts` make.

## Consequences

- An existing Brewery has nothing to change by hand: the same rule files are accepted and refused, and the files in `schemas/` are the same.
- `foedrum status <order>` now reads what the slots are counted from, so, as `foedrum status`, it fails on a holder file of the running serve that cannot be read for a reason other than being missing.
- A change to the `kind`, `language` or `lens` of a proposal's scope changes what a rule file may hold too.
- A change to `MOST_CHECKED_PARTS` changes how many parts a sanitizer's out doc may answer.
- A number that is no issue number is refused with `The issue must be a positive integer, got <n>` by every module that builds an issue's path, the sub-issues' among them.

## Alternatives considered

- **Print the lines above the list for an order too:** they tell of the Brewery, not of the order.
- **Give a rule's `scope` the whole of `RuleScope`:** its globs are one line of at most 300 characters, so a rule file accepted today could be refused.
- **Give the inline path the fence's least length:** a path's mark only has to be longer than the runs inside it.
