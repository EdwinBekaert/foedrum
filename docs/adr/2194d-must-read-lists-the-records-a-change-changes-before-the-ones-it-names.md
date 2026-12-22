# 2194d. Must read lists the records a change changes before the ones it names

Date: 2026-12-22 · Status: Accepted · Amends [0844b](0844b-the-adr-list-command-names-the-decision-records-a-change-asks-its-reader-for.md) (the order of `## Must read`: the changed record files first, then the named records, where it was one list in number order)

## Context

`## Must read` holds at most 40 records, and it was cut by number alone.
A record the change itself edits could be left out while a record it only names stayed.

## Decision

- `## Must read` lists the record files the change changes first, then the other records its written lines name, each group in number order.
- The cut at 40 comes after that, so a named record is left out before a changed one.
- A record the change both changes and names is listed once, with the changed ones.

## Consequences

- A change that changes more than 40 records still leaves some of them out, and the list names their numbers as before.
- The index, its cap and its order stay as they are.
- A Brewery changes nothing by hand: the engine writes the list for each attempt.

## Alternatives considered

- **A higher cap:** every record under `## Must read` is read in full, and the cut by number would still take a changed one first past it.
