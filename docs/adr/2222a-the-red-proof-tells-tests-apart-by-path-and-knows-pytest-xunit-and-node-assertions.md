# 2222a. The red proof tells tests apart by path and knows pytest, xunit and node assertions

Date: 2026-12-25 · Status: Accepted · Amends [2213](2213-a-later-gauger-round-on-code-may-strengthen-tidy-or-show-a-mistake.md) (a survivor round compares tests by their path, places a test whose report names no file, and knows a failed assertion of node's, pytest's and xunit's JUnit), [1702](1702-a-test-the-report-places-at-no-line-is-an-older-one-when-a-changed-test-file-quoted-its-name-at-the-round-s-start.md) (Python's `def` and a C# method declare a name too, and namesakes may be told apart by their groups) and [2091d](2091d-an-unplaced-test-s-name-counts-the-declarations-as-the-files-hold-them-after-the-round.md) (a name reported unplaced more times than it is declared no longer always adds every test of that name)

## Context

A round a mutant step sent back compared tests by their bare names.
A test of the same name in another `describe`, suite or class could be taken for the one that was added or killed a survivor, so a weakened red test passed the proof.
pytest's and xunit's reports name no file for a test, so no test of theirs was placed in a file of the round, and their older `def` and C# tests read as added.
node's, pytest's and xunit's JUnit mark no failed assertion by a type the red proof read, so their rounds were refused for any failing test.

## Decision

These concern the rounds a mutant step sent back, except where they say otherwise.
The rules in full are the [red proof](../design/checks/red-proof.md)'s.
- **A test's path** is what it stands in and then its name: TAP's subtests; JUnit's suites, then the classname. Added, failing, red and killing tests are compared by it; `shownBy` and `killsNoMutant` still name each test as its report does. In every red proof with a test map, the folder of the run is first taken out of a test's name, suites and classname: a runner may write it there, and a survivor's run has a folder of its own.
- **The groups in the source say which declaration is the test.** When the report states a group the file opens, a removed line lies in a killing test only when the groups opened above its declaration are those the report states and no other declaration of the name stands in them, for a name declared once too. When the report states none the file opens, a name declared once is the test's, and a name declared twice is in none.
- **A test with no file is placed by its classname** among the test files of its module that git lists: a file's path, a Python module's dotted path, or the one C# file that declares the class. No single file means no place.
- **Older tests are known** by Python's `def` and C#'s methods too, in every round the red proof reads the added tests of, and the added ones are held by their paths. A name no file quotes whole is counted by the part a file can declare: what follows its last ` > `, or the method of a C# display name, whose rows in one class count once. In a round a mutant step sent back, a test a classname places in a file that neither the round nor the step changed is older.
- **The groups say which namesakes are new**, in every one of those rounds. When a name is reported unplaced more times than it is declared, the added tests are the paths whose groups the files declare too few times, and all of the name's paths where the groups cannot tell.
- **A second mark, for the round's own red test only.** pytest's and xunit's by how the message starts, where the type says nothing; node's by the code of the error the test threw. The load-error search of [0535](0535-the-red-proof-leaves-a-failed-assertion-s-text-out-of-its-load-error-search.md) does not read it, so a text the code under test writes leaves nothing out of that search.

The classname and the failure's text are written by the code under test.
The classname is only compared with git's paths and declared classes, and the lines of a message are skipped where node's print is read for a property.

## Consequences

- A batch under way needs no change, and a Brewery changes nothing by hand.
- A removed line of the first round counts as outside every test, so the round is refused, where the source cannot tell which declaration is the test: two declarations of the name in the same groups, a test that a class in the same file inherits, or, when the report states a group the file opens, a declaration of the name under a `describe` whose name is a variable.
- Still open, so a weakened namesake can pass, when the killing test is declared where no line shows its name (a loop, a helper, `t.test`, a name on the next line) and the one namesake a line declares stands in the same groups, or the report states no group the file opens, as for a top-level killing test.
- Still open too: a removed line is matched to a test by name and groups, never by file, so a namesake in another test file is taken for the killing test. And where no part of a path names the file, as in TAP and node's JUnit, namesakes in two files share one path.
- A pytest suite whose classes do not start with a capital, and a class two C# test files declare (a partial class), place no test.
- A thrown error that carries the code `ERR_ASSERTION` reads as a failed assert. Code under test can also just assert, so no mark is proof against it.
- A test in a test file that neither the round nor the step changed, placed by its report's own `file` at no line, still reads as added when no changed file declares it, as before.
- Code: `testPath` in `src/formats/test-report.ts`, the marks in `src/formats/junit.ts`, `classnameFiles` in `src/checks/classname-files.ts`, `withoutRoots`, `lineOutsideTests` and `testsAddedBy` in `src/checks/red-proof.ts`.

## Alternatives considered

- **One mark for the load-error search and the round's own red test.** The search leaves a marked failure's text out, so a message the code under test writes could hide a load error.
- **Place a test by its failure's text.** A passing test has none, and the code under test writes it.
