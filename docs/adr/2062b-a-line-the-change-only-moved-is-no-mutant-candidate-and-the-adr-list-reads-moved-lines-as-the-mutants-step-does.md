# 2062b. A line the change only moved is no mutant candidate, and the ADR list reads moved lines as the mutants step does

Date: 2026-12-20 · Status: Accepted · Amends [0311](0311-brett-s-mutants-of-a-target-land-on-lines-the-change-added-in-a-code-area-of-the-test-map.md) (which added lines are candidates: not a line git sees as moved) and [0844b](0844b-the-adr-list-command-names-the-decision-records-a-change-asks-its-reader-for.md) (git finds moved blocks in `blocks` mode, and `writtenLines` reads through the shared `addedLines`) · Amended by [2062c](2062c-a-kept-verdict-is-mapped-through-the-lines-a-round-moved-though-they-are-no-mutant-candidate.md), [2089](2089-a-commit-that-credits-claude-fails-the-attempt-and-the-readings-its-reviews-found-loose-are-tightened.md) and [2091](2091-a-round-that-only-moves-lines-tests-nothing-only-when-the-whole-change-shows-them-moved.md)

## Context
The mutants step took every line a change added as a candidate, and a line the change only moved is an added line in the diff.
On 20 December, batch replays of #455 (foedrum#971) and #461 (foedrum#840) paid mutant rounds for survivors on old main code that a refactor of the `fine` step had moved, so the gaps were already on main.
The ADR list already reads a coloured diff to tell a moved line from a written one, with its own copy of that reading.

## Decision
- **`src/checks/moved-lines.ts` is the one reading of "moved".** `addedLines` gives each added line of a coloured diff with its file, its line in the new file and whether git coloured it as written; `movedLines` gives those it did not, and `withoutMoved` takes them out of the `added` and `addedAt` of a plain diff's files, by file and line, leaving `removed` as it is; `withoutMovedAway` takes the removed side of each moved line out of `removed` and `removedAt`, matched by text, since a moved block deleted no code where it was. The ADR list's `writtenLines` and the mutants step both read through `addedLines`, so they never disagree on what moved is.
- **The mutants step reads the change twice:** the plain diff as before, and the same range coloured as `diffArgs` fixes (`readColouredDiff`, with no context lines, as the plain read has none). The files it checks mutants against, and the rounds' summaries, are the plain diff's without the moved lines. A moved line gets the reason a line the change did not add gets, and no scratch tree is opened for it.
- **A moved line the change also edits stays a candidate,** since git colours the edited line as written.
- **A later round reads the change twice coloured:** the round's range and the batch's whole change. A line is old code only when both show it as moved, so a line the batch wrote stays a candidate when a round moves it; `withoutMoved` and `withoutMovedAway` take the coloured diffs and keep to the lines all of them show as moved.
- **`diffArgs` asks for `--color-moved=blocks`,** not `zebra`: a moved line is painted with one colour, and the reading still counts the alternate colour as moved.
- **A coloured diff git cannot give** leaves the round's mutants not judged, with git's reason, as a plain diff it cannot give does.

## Consequences
- A refactor that moves a block no longer costs a mutants round for the block's old gaps.
- Cost: one more `git diff` for each judged attempt, of the range the plain one reads, and a second for a later round, of the batch's whole change.
- A moved block shorter than git's minimum (20 alphanumeric characters) is not seen as moved and stays a candidate.
- A round that only moves lines says it changed no line of code, as one that only deletes them does.
- Code: `src/checks/moved-lines.ts` (`withoutMoved`, `withoutMovedAway`), `changeOf` in `src/checks/mutant-run.ts`, `readColouredDiff` in `src/checks/step-commits.ts`, `diffArgs` in `src/checks/adr-list.ts`.
