# 2062c. A kept verdict is mapped through the lines a round moved, though they are no mutant candidate

Date: 2026-12-20 · Status: Accepted · Amends [2062b](2062b-a-line-the-change-only-moved-is-no-mutant-candidate-and-the-adr-list-reads-moved-lines-as-the-mutants-step-does.md) (the files a round's kept verdicts are mapped through keep the moved lines), [0441](0441-after-a-taster-s-round-the-mutant-step-tests-only-the-lines-the-round-changed.md) (the lines the round did not add, which a kept verdict is matched to, are the lines it left and the lines it only moved) and [0488](0488-after-a-merge-of-the-base-the-mutant-step-tests-the-whole-change-again.md) (a kept verdict is mapped through the round's hunks, whose added lines include the moved ones) · Amended by [2091](2091-a-round-that-only-moves-lines-tests-nothing-only-when-the-whole-change-shows-them-moved.md)

## Context
[ADR 2062b](2062b-a-line-the-change-only-moved-is-no-mutant-candidate-and-the-adr-list-reads-moved-lines-as-the-mutants-step-does.md) takes the lines git colours as moved out of the lines a mutant may land on.
A Brett attempt after a Taster's round also keeps the verdicts of the attempt before, each recorded on the line it is on now, found through the round's hunks ([ADR 0441](0441-after-a-taster-s-round-the-mutant-step-tests-only-the-lines-the-round-changed.md), [ADR 0488](0488-after-a-merge-of-the-base-the-mutant-step-tests-the-whole-change-again.md)).
A moved line is still a line of the round's new side: it takes a place in the file, and the old lines the round left sit around it.
Read with the moved lines taken out, a round that moves a block above a verdict's line numbers the old lines wrong, and a moved line whose text equals that of a line left below takes the left line's place.

## Decision
- **A kept verdict is mapped through the round's diff with its moved lines in it** (`placed` in `changeOf`, `src/checks/mutant-run.ts`): its added lines are every line the round put in the new file, moved or written, and its removed lines are as before.
- **A mutant is checked against the diff without them** (`files`), as 2062b has it: only the lines the round wrote are candidates.
- The two readings of one round differ only in the moved lines, and the coloured diff decides which they are.

## Consequences
- A verdict whose line sits below a moved block is kept on its new line, and a moved line never takes the place of an identical line the round left.
- A round that only moves lines has no candidate, so it runs no unmutated run and no mutant, and its summary says the round changed no line of code; the verdicts of the round before stand on their new lines.
- Code: `changeOf` and `keptOf` in `src/checks/mutant-run.ts`.
