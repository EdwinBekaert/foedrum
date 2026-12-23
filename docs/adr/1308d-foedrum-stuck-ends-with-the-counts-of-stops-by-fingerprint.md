# 1308d. `foedrum stuck` ends with the counts of stops by fingerprint

Date: 2026-12-09 · Status: Accepted · Amends [1308b](1308b-the-fold-attaches-to-each-stop-the-command-that-resolved-it-and-stop-history-counts-stops-by-fingerprint.md) (its note that nothing calls `stopHistory` yet: the block below does) · Amended by [2197](2197-foedrum-stuck-counts-the-kinds-of-past-stops-and-history-lists-them.md)

## Context
[ADR 1308b](1308b-the-fold-attaches-to-each-stop-the-command-that-resolved-it-and-stop-history-counts-stops-by-fingerprint.md) made `stopHistory` count the stops the store holds by fingerprint, and [ADR 1308c](1308c-a-stuck-batch-recommends-the-command-that-resolved-its-stop-most-often-before.md) read it for one stop.
A person who wants to know which stops keep coming back has no place that shows the whole.

## Decision
- **A block at the end of `foedrum stuck`**, after the marked batches, shown with no Stuck batch too, and absent when the store holds no stop.
- **One line per fingerprint**: `<fingerprint>: N stops, M batches, R resolved by a person, W worked`, with the fingerprint as `stopFingerprint` writes it.
  - R counts every stop a person's command resolved, and W those known to have worked, so a resolution not yet known is in R and not in W.
- **Under it one line per batch**: the batch named as `foedrum status` names it, then its stops there, in the order of the batches in the store.
  - That is `#<n>` for a Brewery issue, `#<order> (<alias>#<n>)` for a claimed batch whose Brewery issue is open and `<alias>#<n>` before, never the id the store gives it ([ADR 0450](0450-no-command-takes-a-batch-id-and-no-line-offers-one.md)).
- **`stuckCounts(state)`** in `src/cli/stuck-counts.ts` builds the lines from `stopHistory`; `formatStuck` appends them.

## Consequences
- The counts are those of the rows the store still holds: rack's archive deletes a finished batch's rows, so a fingerprint's counts can shrink.
- No event is new, and nothing is migrated.

## Alternatives considered
- **A new command such as `foedrum stops`:** a command adds a schema, a registration and a plugin surface for one block of lines.
