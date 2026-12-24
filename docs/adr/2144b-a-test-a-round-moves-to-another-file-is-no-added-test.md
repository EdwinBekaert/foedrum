# 2144b. A test a round moves to another file is no added test

Date: 2026-12-22 · Status: Accepted · Amends [0474](0474-a-gauger-round-the-cellarman-sent-back-that-only-updates-older-tests-is-proven-by-passing.md) and [1798b](1798b-a-gauger-round-that-starts-on-code-and-changes-only-tests-or-nothing-is-proven-by-passing.md) (a round on code that moved a test may change a file neither the base holds nor any step added, though it adds no test), [1798e](1798e-a-gauger-round-that-starts-on-code-and-adds-a-test-is-proven-by-passing.md) (a round on code that moved a test may change the files one that added a test may), [2016](2016-a-round-that-renames-or-rewrites-the-first-round-s-tests-adds-no-test.md) (a moved test is not added either) and [2091d](2091d-an-unplaced-test-s-name-counts-the-declarations-as-the-files-hold-them-after-the-round.md) (the count of a name's declarations takes in the lines a round moved) · Amended by [2213](2213-a-later-gauger-round-on-code-may-strengthen-tidy-or-show-a-mistake.md)

## Context
2016 reads a test file that drops a line opening a `test(` or `it(` call, and adds no more of them, as an edit of its tests.
A test moved unchanged into another file left an edit behind and arrived in a file that was none, so the red proof counted it as added.
A round a mutant step sent back that strengthened one older test and moved another then owed a kill for the moved one.
Counting it as added also let a round on code move a test into a new file, such as a split a Taster asks for, and be proven by passing (1798e).
No failing test can be written for such a move, so that has to stay.

## Decision
- **A moved test is not an added one.** A line that opens a test call, removed from such an edited file and added to another file, compared without its indentation, is a moved test.
- **A file gives away only the openings it has fewer:** no more lines than it removes above those it adds. So a test it renamed is no move, and a new test may take the old name.
- **One moved line answers one added line,** and an edited file that gained it takes it before a file that is none.
- **The new file holds the moved name.** A test the report places there is an older one when the moved line quotes its name, and the declarations on the moved lines count for the unplaced tests of that name.
- **On code, a move keeps the file rule of an added test.** A sent-back round that started on code and moved a test into a file that is no such edit may change any file in a test area, a new one included, as 1798e lets one that added a test, and with the same refusals. The moved test owes no kill.
- **A moved test of the first round still rewrites it.** The move removes a line the first round added to that file, so the rule for such a removed line holds as before ([1798f](1798f-a-findings-routed-gauger-round-on-code-may-correct-a-line-the-first-round-added.md), [1897](1897-a-gauger-round-a-mutant-step-sent-back-that-adds-a-test-is-proven-by-a-test-killing-a-survivor.md)).

## Consequences
- Only the opening line is compared, so a body rewritten on the way is not seen.
- A test whose name stands on a line after the one that opens its call still counts as added, and so does a placed test whose opening line builds its name instead of quoting it.
- A test moved out of a file that gets as many new openings as it loses still counts as added.
- A sent-back round that did not start on code, and moves an older test into a file it creates, changes a file neither the base holds nor any step added, so it is not proven by passing ([red proof](../design/checks/red-proof.md)).
- A split of a test file on code may put shared setup in a new support file of a test area.
- No Brewery has to change anything by hand.
- Code: `testsAddedBy`, `movedOpenings` and `judgeMapped` in `src/checks/red-proof.ts`.
