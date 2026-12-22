# 2144b. A test a round moves to another file is no added test

Date: 2026-12-22 · Status: Accepted · Amends [2016](2016-a-round-that-renames-or-rewrites-the-first-round-s-tests-adds-no-test.md) (a moved test is not added either) and [2091d](2091d-an-unplaced-test-s-name-counts-the-declarations-as-the-files-hold-them-after-the-round.md) (the count of a name's declarations takes in the lines a round moved)

## Context
2016 reads a test file that drops a line opening a `test(` or `it(` call, and adds no more of them, as an edit of its tests.
A test moved unchanged into another file left an edit behind and arrived in a file that was none, so the red proof counted it as added.
A round a mutant step sent back that strengthened one older test and moved another then owed a kill for the moved one.

## Decision
- **A moved test is not an added one.** A line that opens a test call, removed from such an edited file and added to another file, compared without its indentation, is a moved test.
- **A file gives away only the openings it has fewer:** no more lines than it removes above those it adds. So a test it renamed is no move, and a new test may take the old name.
- **One moved line answers one added line,** and an edited file that gained it takes it before a file that is none.
- **The new file holds the moved name.** A test the report places there is an older one when the moved line quotes its name, and the declarations on the moved lines count for the unplaced tests of that name.

## Consequences
- Only the opening line is compared, so a body rewritten on the way is not seen.
- A test whose name stands on a line after the one that opens its call still counts as added, and so does a placed test whose opening line builds its name instead of quoting it.
- A test moved out of a file that gets as many new openings as it loses still counts as added.
- A sent-back round that moves an older test into a file it creates, and adds no test, changes a file neither the base holds nor any step added, so it is not proven by passing ([red proof](../design/checks/red-proof.md)).
- No Brewery has to change anything by hand.
- Code: `testsAddedBy` and `movedOpenings` in `src/checks/red-proof.ts`.
