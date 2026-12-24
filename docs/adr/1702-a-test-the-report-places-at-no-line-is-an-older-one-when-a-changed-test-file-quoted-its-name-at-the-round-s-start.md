# 1702. A test the report places at no line is an older one when a changed test file quoted its name at the round's start

Date: 2026-12-09 · Status: Accepted · Amends [0474](0474-a-gauger-round-the-cellarman-sent-back-that-only-updates-older-tests-is-proven-by-passing.md) (a report that places a test nowhere no longer always means the round added one) and [1639](1639-a-gauger-round-a-rewind-with-a-note-scheduled-is-proven-by-passing-when-it-only-updates-tests.md) (its "no test added" condition reads an unplaced test by its name) · Amended by [2016](2016-a-round-that-renames-or-rewrites-the-first-round-s-tests-adds-no-test.md) and [2091d](2091d-an-unplaced-test-s-name-counts-the-declarations-as-the-files-hold-them-after-the-round.md)

## Context
ADR 0474 proves a Gauger round that only updates older tests by passing when it added no test, and reads whether it did by the line the report gives each test. A test the report places at no line made the round count as one that added a test, since the report could not tell.

Node's TAP reporter writes a `location` only for a failing test, and its JUnit reporter a `file` with no `line`. In a node repository, such as Foedrum's own, every test of a run that passes is placed at no line, so every such round counted as adding a test and the proof by passing never applied. On Brewery #257 (foedrum#1671), gauge #3 changed one line inside an older test, ADR 1639's conditions all held, and red #3 still failed with "no test fails": 55 leaf tests, none placed. A person had to rewind again.

## Decision
A leaf test the report places at no line is decided by its name. It is an older test when a test file the round changed, or the step changed and the round did not add, quotes its exact name, in `'`, `"` or a backtick, in the file as it was at the round's start commit, or when a template literal that opens a `test(` or `it(` call there fits it, each `${…}` hole matching any text (the literal's start opens the name, its end closes it, and the parts between the holes follow in order). A literal whose text outside its holes holds no letter or digit declares nothing. Each such declaration answers one test: when the run reports a name more times unplaced than the start files declare it in all, the round added a test. A template literal anywhere else, such as an assertion's message, declares nothing. Otherwise the round added it, as before. A name built at run time by anything but such a template literal is never quoted, so it still counts as added, and so does a renamed test.

A template literal is read as a pattern because a test whose name is built from a declaration that was already there at the round's start is an older test, as a test the report places at a line, such as a row of a table, keeps its declaration's line. A single-quoted or double-quoted string holds `${…}` as plain text and is no pattern.

A test the report places at a line is judged by its line, as before.

The red proof reads, each once, at the round's start commit in the repository's clone: each file the round changed that existed at the round's start, and each file the step changed that lies in a test area of the test map and that the round did not add (the batch's own test file, which an earlier round added, is one). It reads them only when the report leaves a test unplaced, and never a file the round added. A file it cannot read makes the step Stuck (`environment`), and the verdict says nothing of that file's content.

## Consequences
- A round like #257's gauge #3, one line changed inside an older test with every test passing, is proven by passing, with `shownBy` set to the red tests of the success before the rewind.
- A round that adds or renames a test is still proven red: its new name is in no start file.
- The rule stays fail-closed: a name no start file quotes whole or fits by a template literal is taken as added. A test added under a name an older test file already declares, in a file the red proof reads, is taken as older, once for each declaration of it. Quotes and comments are not told apart from code, so the matcher reads a literal only right after a `test(` or `it(` that no identifier character or dot precedes.

## Alternatives considered
- **Read the names from the round's diff only.** A line changed inside a test body carries no declaration, so an older test would stay unplaced and the round would still be refused.
- **Make the test map's reporter write a line for a passing test.** The reporter is the repository's, and node's has no such option.
