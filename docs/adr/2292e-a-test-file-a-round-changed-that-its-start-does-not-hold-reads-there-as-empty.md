# 2292e. A test file a round changed that its start does not hold reads there as empty

Date: 2026-12-25 · Status: Accepted · Amends [2124b](2124b-a-gauger-round-is-read-without-what-a-merge-of-the-base-brought-in.md) (a file read at the round's start for an unplaced test may be one the start does not hold)

## Context

For a test its report places at no line, the red proof reads the files a sent-back round changed as they were at the round's start.
A round that merged the base midway and then edited a test file the merge brought in has a changed file that was not there then.
The read failed, and the step ended blocked (`cannot be read`).

## Decision

- **A file the round changed that the commit at its start does not list reads there as empty.**
- One the commit lists, or whose listing git cannot give, and that git cannot read still blocks the red proof on its environment.

## Consequences

- A batch under way needs no change, and a Brewery changes nothing by hand.
- Code: `readAtStart` in `src/checks/mapped-proof.ts`, which reads through `readFileIfHeld` (`src/checks/step-commits.ts`).
- Design: [the red proof](../design/checks/red-proof.md).

## Alternatives considered

- **Keep blocking the red proof.** A file the start does not hold declares no test there, so nothing is unknown about it, and no later attempt can make the start hold it.
