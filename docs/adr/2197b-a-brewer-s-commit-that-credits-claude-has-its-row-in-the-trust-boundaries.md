# 2197b. A brewer's commit that credits Claude has its row in the trust boundaries

Date: 2026-12-22 · Status: Accepted · Amends [2089](2089-a-commit-that-credits-claude-fails-the-attempt-and-the-readings-its-reviews-found-loose-are-tightened.md) (a row of the trust boundaries covers the attribution check)

## Context

ADR 2089 left the check without a row in [trust-boundaries](../trust-boundaries.md) until the maintainer decided whether to add one.
Of the 9,053 commits on main since 24 October, 6 credit Claude, and 4 of those are by one machine's git user, all on 20 December.

## Decision

- **The maintainer adds the row**: risk "A brewer's commit that credits Claude as its author", owner the scan of a committing brewer's `done` attempt, which reads its commit messages (`scanAttribution`, ADR 2089, [ADR 2089c](2089c-only-a-co-authored-by-line-tells-a-person-named-claude-from-the-tool.md)), recorded second layers none.
- **The row says Claude**, where ADR 2089 proposed "a tool", because the scan only looks for Claude.

## Consequences

- The check itself does not change, and an existing Brewery need change nothing.
