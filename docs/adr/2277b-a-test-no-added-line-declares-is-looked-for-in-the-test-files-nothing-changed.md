# 2277b. A test no added line declares is looked for in the test files nothing changed

Date: 2026-12-25 · Status: Accepted · Amends [1702](1702-a-test-the-report-places-at-no-line-is-an-older-one-when-a-changed-test-file-quoted-its-name-at-the-round-s-start.md) (which files declare an older test: also those nothing changed, for a test no line the round adds declares)

## Context

A test the report places at no line, as node places every passing test, was judged by the files the round changed and the test files the step changed.
One that stands in a file neither changed was declared by none of them, so it counted as added by the round.

## Decision

The rule in full is the [red proof](../design/checks/red-proof.md)'s.

- **The other test files are read only when needed**: when a sent-back round seems to have added a test the report places at no line, and no line the round adds declares it.
- **They are every other file of a module's test area** that the round's start holds.
- **A declaration there makes the test an older one**: a line that opens a `test(` or `it(` call with the name, or the part after its last ` > `, or a template literal that fits either, or declares it with Python's `def` or as a C# method.
  A name a file only quotes is no test of that file.
- **Declarations are not counted** in these files: one answers every test of its path.

## Consequences

- A batch under way needs no change, and a Brewery changes nothing by hand.
- Such a round reads every test file of the repository's test areas at its start, one git read each.
- A test file that cannot be read there ends the red proof Stuck on its environment.
- Still open: a test the round adds by a loop or a helper, whose name, or the part after its last ` > `, a test file nothing changed declares, is taken as older.
- Code: `addedByNoLine` and `declaredIn` in `src/checks/red-proof.ts`, `proveMapped` in `src/checks/mapped-proof.ts`.

## Alternatives considered

- **Read every test file for every unplaced test.** Most rounds write each test they add on a line of their own change, so the files nothing changed have nothing to say about them.
