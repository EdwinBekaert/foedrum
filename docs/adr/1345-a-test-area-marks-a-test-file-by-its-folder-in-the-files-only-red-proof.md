# 1345. A test area marks a test file by its folder in the files-only red proof

Date: 2026-12-05 · Status: Accepted · Amends [0512](0512-the-red-proof-runs-only-the-test-files-the-step-changed-when-the-repository-names-testfiles.md) (the files-only run names only a file whose name marks a test) · Amended by [1487](1487-a-folder-marked-test-file-is-named-only-in-the-module-s-own-languages.md)

## Context
The files-only red proof ([ADR 0512](0512-the-red-proof-runs-only-the-test-files-the-step-changed-when-the-repository-names-testfiles.md)) named a changed test file only when its file name marked a test (`namesTestFile`).
A repository whose runner finds tests by folder, such as every `.py` under `tests/` or every file under `__tests__/` in Jest, has test files whose name holds no such mark.
The run then named none of them, and a correct red step was refused as having no failing test.
The Taster raised it on Brewery #90, and Foedrum's own tests, all named `*.test.ts`, never showed it.

## Decision
- **A file in a module's test area counts as a test file** for the files-only run, whatever its name: the area is the module's `tests.paths` or `tests.projects` of the test map, which the red proof already reads (`areaOf`). A kind's file stays with its kind, and an `inline` module has no test area.
- **A helper, a fixture, a mock or a data file does not count.** The engine reads no file content, so it tells them by name, folder or extension: a file named `helper(s)`, `conftest` or `__init__` (any extension), a file under a `helpers`, `fixtures`, `__fixtures__` or `__mocks__` folder below the root of its test area (a folder of that name above the root, as in `packages/fixtures/tests/add.py`, counts for nothing), and any file whose extension is no extension of code (`py`, `js`, `ts`, `rb`, `go`, `cs` and the other languages of `CODE_NAME` in `src/checks/gravity.ts`): a data file, a golden file or a file with no extension would make the runner fail at collection, so a list of the data extensions would never be complete. A file whose name marks a test is named as before, in a helper or fixture folder too, except a data file by the extensions of ADR 0512.
- **A helper of a test area that carries none of these signals** (a support file named `utils.py`) is named and run: the runner given it reports no test, so a repository keeps it out by a name or folder above.

## Consequences
- A repository whose tests are marked only by their folder gets the files-only run, with the changed files of the test area named.
- A step that changed a test file whose name marks no test and is outside every test area is still refused as having no failing test.
- **Brewery migration:** none: the engine restarted with a pull reads the new rule.
