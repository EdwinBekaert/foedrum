# 2333. A `.cfc` file is code, and a `function` line declares a test

Date: 2026-12-27 · Status: Accepted · Amends [2222a](2222a-the-red-proof-tells-tests-apart-by-path-and-knows-pytest-xunit-and-node-assertions.md) and [2277b](2277b-a-test-no-added-line-declares-is-looked-for-in-the-test-files-nothing-changed.md) (which lines declare a test in code: also one that writes `function` before its name), [2213](2213-a-later-gauger-round-on-code-may-strengthen-tidy-or-show-a-mistake.md) (a removed line's test is also found by such a line) and [1345](1345-a-test-area-marks-a-test-file-by-its-folder-in-the-files-only-red-proof.md) (`Application.cfc` is a support file too)

## Context

The red proof knew two declarations in code, Python's `def` and a C# method, so a test a `.cfc` component writes as `function testMore()` was declared by no line.
An inherited test of that form that a merge of the base brought, placed at no line by the report, could count as added, so a round that wrote no test could be proven.
`.cfc` was also no extension of code, so a shared component whose name marks no test was never opened for the files it mentions, and a test file it mentions was not found as one the run can load.

## Decision

- **A line that writes `function <name>(` declares the test `<name>`**, beside Python's `def` and a C# method (`codeDeclarationOf` in `src/checks/red-proof.ts`).
  The name is the whole one, without the class a display name adds, as for a C# method.
- **A `function` line declares only a name that holds no space or opening parenthesis** as the run reports it: a name that does is a sentence or carries arguments, and a helper named by its first word declares nothing of it.
- **The keyword `function` is read in any case**, as CFML reads it.
- **`.cfc` is an extension of code** (`CODE_NAME` in `src/checks/gravity.ts`).
- **`Application.cfc` is a support file**, in any case, as the engine loads it for a folder's setup (`SUPPORT_NAME` in `src/checks/gravity.ts`).

## Consequences

- The `function` form is read in any file, as the other two forms are, so a JavaScript or PHP function with a test's name declares that test too, and a round that wrote a test of that name can be refused.
- With `testFiles`, a `.cfc` file of a test area is no longer left out as data: the red proof and the mutant step name it on the line, unless it is a helper, `Application.cfc` included, a fixture, a mock or of another language than the module's own.
- So a shared component whose name marks no test, outside a helper folder and no support file by its name, is named to the runner, which may report it as a failing test.
- A shared `.cfc` of a test area is read for the test files it mentions.
- An existing Brewery need do nothing.
  A repository that keeps shared components among its `.cfc` tests keeps them in a `helpers` folder to leave them off the line.
- Design: [the red proof](../design/checks/red-proof.md).

## Alternatives considered

- **Read the `function` form only in `.cfc` files:** a declaration is told from a line alone, for every form, and no reader is given the file's name.
- **Open `.cfc` files only for what a run can load, and leave them data on the line:** it takes a second list of extensions that says which files are code.
