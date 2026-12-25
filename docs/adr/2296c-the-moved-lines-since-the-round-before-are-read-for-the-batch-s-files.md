# 2296c. The moved lines since the round before are read for the batch's files

Date: 2026-12-25 · Status: Accepted · Amends [2287c](2287c-the-change-since-an-earlier-tree-is-read-only-for-the-files-that-are-judged.md) (the mutant step's coloured read since the round before names the batch's files too, and it is not split over several calls)

## Context

A later round of the mutant step reads the moved lines twice, in the range since the round before and in the batch's whole change, and a line is old code only when both show it as moved.
The read since the round before printed every file of its range, though the whole change holds the batch's files alone, and a diff read holds at most 16 MiB of git's output.

## Decision

- **The coloured read since the round before names the batch's files, each by its old and its new path**, a file the batch deleted included, since a line may have moved out of it.
- **Paths that need more than one command line are not split: every file is read.**
  Git marks a move only among the files of one call, so a split read would miss a move between files of two calls.
- The read of the whole change names no path, as before.

## Consequences

- A file of the range outside the batch's change does not count against the 16 MiB, unless the batch's paths are too many for one command line.
- An existing Brewery need do nothing.
- Code: `changeOf` in `src/checks/mutant-run.ts` and `readColouredDiff` in `src/checks/step-commits.ts`.
- Design: [tasting](../design/recipes/tasting.md).

## Alternatives considered

- **Splitting the paths over several calls, as `readDiff` does.** A line moved between two files of different calls would read as written.
