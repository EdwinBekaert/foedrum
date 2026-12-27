# 2360d. `foedrum grant` and `foedrum revoke` take several kinds in one command

Date: 2026-12-27 · Status: Accepted · Amends [2226a](2226a-the-engineer-hands-the-barkeeper-each-right-by-kind.md) (one command hands over or takes back several kinds)

## Context

With no right handed over every change asks the engineer for a yes, and `foedrum grant` handed over one kind at a time.

## Decision

- `foedrum grant <kind>...` hands over each kind named, and `foedrum revoke <kind>...` takes each back, with one event for each, in one transaction. A kind named twice counts once.
- One name refused changes none: a name that is no kind, one that stays the engineer's, a grant of a right already held or a revoke of one not held.
- `foedrum grant` with no kind lists them as before, and no right is handed over by default.

## Consequences

- The events keep one `kind` each.
- **Migration:** none. A command with one kind is typed as before, and no file of a Brewery changes.

## Alternatives considered

- **Hand over the names that pass and name the refused one:** the engineer would have to read back which rights the Barkeeper holds now.
- **One event that lists the kinds:** it changes the event, and one for each kind already says who handed over what.
