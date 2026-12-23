# 2194c. The Cellarman and the Nipper write the doc line the order asks for

Date: 2026-12-22 · Status: Accepted · Amends [2107](2107-a-person-s-answers-are-the-batch-s-decisions-and-a-round-of-docs-findings-goes-to-the-docs-step.md) (the Cellarman and the Nipper leave the docs to the docs step, except a line the order itself asks for)

## Context

The Cellarman and the Nipper left every doc to the docs step.
That step is skipped when the repository's test map has no docs part, and is not given a page whose `describes` does not match the changed code, so a line the order asked for could go unwritten.
In Nip no Taster catches the missing line.

## Decision

- A line in the README, a design page or a decision record that the order itself asks for is the Cellarman's and the Nipper's to write.
- Every other doc stays with the docs step.

## Consequences

- **By hand in an existing Brewery with its own copy of `cellarman.md` or `nipper.md`.**
  - A file of the Brewery's `brewers/` with the name of a default replaces that default whole, so such a copy keeps its old text.
  - Add to its rule **Leave the docs.**: "A line in the README, a design page or a decision record that the order itself asks for is yours; every other doc stays with the docs step."
  - A Brewery with no copy of these files needs to do nothing.
