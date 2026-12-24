# 2089. A commit that credits Claude fails the attempt, and the readings its reviews found loose are tightened

Date: 2026-12-22 · Status: Accepted · Amends [0151](0151-brewers-write-no-attribution.md) (the setting is not enough: the commit scan reads for attribution), [0187](0187-a-committing-brewer-s-attempt-is-scanned-for-secrets-when-it-ends-done.md) (the scan of a `done` attempt reads for it too, and its retry is told so), [0971](0971-a-documentation-step-at-the-end-of-the-build-writes-the-docs-the-change-made-stale.md) (what a merge of the base brought in does not count), [2058](2058-serve-starts-the-later-round-of-a-reviewed-pull-request-once-it-is-ready-green-and-quiet.md) (what a later round reads), [2061](2061-the-cropper-proposes-a-do-not-apply-when-for-a-rule-argued-as-not-applying-in-more-than-one-batch.md) (what an exception's option quotes) and [2062b](2062b-a-line-the-change-only-moved-is-no-mutant-candidate-and-the-adr-list-reads-moved-lines-as-the-mutants-step-does.md) (the removed side of a move is matched per file) · Amended by [2089c](2089c-only-a-co-authored-by-line-tells-a-person-named-claude-from-the-tool.md) and [2197b](2197b-a-brewer-s-commit-that-credits-claude-has-its-row-in-the-trust-boundaries.md)

## Context

The `attribution` setting of ADR 0151 removes the trailer Claude Code appends, not one the model writes into its own commit message.
Reviews of earlier changes found further readings that said more or less than the record held.

## Decision

- **The scan of a committing attempt also reads each commit message for a line that credits Claude** (`scanAttribution`, `src/formats/commit-scan.ts`): an `Assisted-by` or `Co-Authored-By` trailer that names Claude, or a line that starts `Generated with` and names it. A person named Claude is none. The finding fails the attempt as a secret does, in words of its own when it is all the scan found.
- **No row of [trust-boundaries](../trust-boundaries.md) covers this check.** The row proposed to the maintainer, whose decision adding it is: risk "A commit of a brewer's that credits a tool as its author", owner "The scan of a committing brewer's `done` attempt (`scanAttribution`)", recorded second layers none. Until then the check stands on this record.
- **The documentation step counts no path a merge of the base brought in** since it last succeeded, and a skip for no docs part says whether the batch claimed a pull request or the map cannot be read.
- **A later round of a guest tasting reads the head's checks first**, then only the pull request.
- **An exception's numbered option quotes the dismissals of its rule** by the attempts it cites, three each at most, and a learnings line names the layer of each rule.
- **`withoutMovedAway` matches a moved line within one file.**

## Consequences

- An existing Brewery need change nothing by hand, for this decision or for [ADR 1981b](1981b-a-pilot-batch-commits-its-findings-to-a-brewery-branch-of-its-own.md): no configuration, brewer, recipe or stored event changes its form, and a pilot's branch is made when a pilot first writes.
- A brewer that writes such a line is told that its commits were refused and retries.
- A line moved to another file now counts as removed where it was, so the mutants step may name a change it left out before.
- A merge of the base that came between two runs of the documentation step hides a path the batch put back to what the base holds.
