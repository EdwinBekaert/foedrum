# 2276. The red proof asks the run which declaration of a name is a test's

Date: 2026-12-25 · Status: Accepted · Amends [2222a](2222a-the-red-proof-tells-tests-apart-by-path-and-knows-pytest-xunit-and-node-assertions.md) (a removed line is matched to a test by what the run reports of its file before the groups decide, and a namesake in another test file is not taken for a killing test the run places in its own file) and [2213](2213-a-later-gauger-round-on-code-may-strengthen-tidy-or-show-a-mistake.md) (a removed first-round line is not covered by a killing test the run places in another file, nor by a new test that counts as killing only because a survivor run reached its time limit)

## Context

A round a mutant step sent back may take out a first-round line only inside a test that shows what the round is for.
Which declaration that test is was read from the source and the groups alone, which failed both ways.
A weakened namesake passed when the killing test was declared where no line shows its name, or stood in another file.
A sound round was refused when the only test of its name stood under a group the source does not spell as the report does: an escaped quote, a template, a name on the next line, or `adds...` and `C++` beside a dotted classname.

## Decision

The rules in full are the [red proof](../design/checks/red-proof.md)'s.

- **A removed line is asked only of its file's tests**: those the report or the classname places there, and those placed nowhere.
- **A test counts only where it was seen to fail**: tests of one path in two files each count, and a passing namesake never stands in for a failing one.
- **Two tests of one path for a file name no declaration in it**, unless the report places the killing one at a line that declares its name, which node's TAP does for a failing test.
- **A name written again elsewhere is another test**: the file as the round left it declares the name, but never under the same lines as the removed line's declaration.
- **The one test of its name is its declaration's**: the file declares the name once, still declares it as the round left it, and the run holds one test that declaration can make, so its groups are not compared with the report's.
- **Else the groups decide**, as before, with one limit added: where the report states no group the file opens, a name declared once under a group, which the run holds another test for, is taken only for a test the report places at a line that declares its name.

## Consequences

- A batch under way needs no change, and a Brewery changes nothing by hand.
- Refused, though sound: a line of a test whose path the run holds twice for its file, where its report gives no line that declares it, such as a loop's rows that share one name, a test two modules' runs both report, or, in JUnit without lines, a quoted test beside a hidden namesake.
- Refused, though sound: a line under a group of a test whose report states no group the file opens and gives no line that declares it, when the run holds another test of its name that the line can make, such as, in JUnit without lines, a test under a group named by a variable beside a namesake.
- Refused: a round that moves a killing test to another file and takes its lines out of the old one.
- Refused: a round that moves a test into another group of its file, or rewrites a line it lies under, and removes a line of it.
- Refused: a removed line that only a survivor run ended by its time limit would cover, since that run names no test.
- A file that a later part of the round deleted is judged as empty.
- Still open: a killing test the report and the classname place nowhere may be taken for a namesake in another file, where their paths differ or the other is not reported.
- Still open: a killing test declared where no line shows its name, under a group the file does not name, beside a namesake that stands under just those groups of the killing test that the file does name, or under none where it names none.
- Still open: a relative path in a report places a test in every file whose path ends with it, another module's included, so a killing test may cover a namesake's line there.
- Still open: a namesake whose declaration the round removed or renamed, beside a killing test declared where no line shows its name, when the file then declares the name nowhere and both stand in the same groups or the report states no group the file opens.
- Still open: a test written again in another group whose opening lines read the same, such as a second table opened by `describe.each([`.
- Code: `lineOutsideTests`, `sightedIn` and `mayStandIn` in `src/checks/red-proof.ts`, `killedSurvivors` and `removedOutside` in `src/checks/mapped-proof.ts`, `readFileIfHeld` in `src/checks/step-commits.ts`.

## Alternatives considered

- **Read more forms of a group's name**, escapes and templates among them. Each new form needs its own rule, and none of them finds a test that no line declares.
- **Count the tests of a path alone.** node's TAP places no passing test, so namesakes in two files would refuse the killing test's own lines.
