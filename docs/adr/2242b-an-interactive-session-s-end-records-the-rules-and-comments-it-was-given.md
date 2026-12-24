# 2242b. An interactive session's end records the rules and comments it was given

Date: 2026-12-24 · Status: Accepted · Amends [0338](0338-a-resumed-session-hears-the-comments-made-since-it-last-read-them.md) (a foreground session's end records `commentsHeard`)

## Context

[ADR 0338](0338-a-resumed-session-hears-the-comments-made-since-it-last-read-them.md) records no `commentsHeard` at the end of a foreground session: its retry started fresh, so no mark would be read.
Since [ADR 1977](1977-the-retry-of-an-interactive-session-whose-out-doc-was-refused-continues-that-session.md) the retry of an interactive session whose out doc was refused continues that session.
With no mark, that retry was told every comment of the order again as new.
The end carried no `houseYeast` either, so the learning list could not see which rules the session had.

## Decision

- **The end of an interactive session's attempt carries `houseYeast` and `commentsHeard` from its plan**, as a headless run's end does, however the runner ended the attempt once it had a plan.
- **It carries no `read`**, as [ADR 1192a](1192a-a-brewer-attempt-records-digests-of-the-brewer-file-inputs-and-rules-it-read.md) decides.

## Consequences

- The retry that continues a session hears only the comments made above the mark its attempts recorded.
- A retry that opens a new session reads the whole thread, as before: a mark counts for its own session only.
- The `learnings` input gets a `house-yeast` line for a finished interactive attempt whose step takes house-yeast rules, also when none were selected.
- A session `foedrum resume` opens is given no rules and told no comments, so its end records neither.
- **An existing Brewery:** nothing by hand.
  An attempt that ended before this version recorded no mark, so the retry that continues its session hears the whole thread once.
