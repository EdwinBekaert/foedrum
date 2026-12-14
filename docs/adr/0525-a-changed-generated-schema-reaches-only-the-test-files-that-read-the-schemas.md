# 0525. A changed generated schema reaches only the test files that read the schemas

Date: 2026-12-03 · Status: Accepted · Amends [0241](0241-each-test-runs-at-the-stage-where-it-pays-the-check-runs-the-test-files-a-change-reaches.md) and [0515](0515-a-changed-test-helper-reaches-only-the-test-files-that-import-it.md) (a change to a file under `schemas/` reaches the test files that read the generated schemas by path, where it reached every test file before). · Amended by [1819](1819-a-changed-file-that-tests-read-by-path-reaches-only-the-test-files-that-name-it.md) and [1833](1833-a-change-to-a-schema-source-reaches-the-tests-that-read-the-generated-schemas.md)

## Context
ADR 0241 made a change to any file that is not TypeScript outside the docs reach every test file, since tests read such files by path; ADR 0515 kept that rule.
The JSON schemas under `schemas/` are written by `scripts/generate-schemas.ts` from the zod schemas in `src/schemas/`, and change whenever an event or an out doc does, which most engine batches do.
So their green (`testChanged`, ADR 0513) ran every unit, property and chaos test file: Brewery batches #84 (#1315) and #91 (#1335) did on 2026-12-03, only because they changed `schemas/event.json` (#1364).
The source they are generated from already reaches every test file that imports it.
Only `test/unit/json-schema.test.ts` reads the generated files, comparing them with what the generator writes; a few other test files name a `schemas/<name>.json` path in their text.

## Decision
- **A change to a file under `schemas/` reaches the files whose text names the generated folder, and the test files whose relative imports lead to one of them**: a `'schemas'` string, as `join()` takes the folder, or a `schemas/<name>.json` path not under `src/`, read as text as the imports are (`READS_SCHEMAS`, `scripts/affected-tests/core.ts`).
- **A change to the package files, `tsconfig.json`, `scripts/`, `test/fixtures/` or any other file that is not TypeScript outside the docs and `schemas/` still reaches every test file.**

## Consequences
- In Foedrum's tree today, a change to `schemas/event.json` alone reaches 9 test files, `json-schema.test.ts` among them, where it reached every test file.
- The text reading may find a file that names another folder called `schemas`, or a schema path in a fixture string; that adds a test file and never leaves one out.
- A test that reads a generated schema through a path its text does not spell (built from parts other than a `'schemas'` string) is not reached: it spells the path, or the reading learns the form.
- An existing Brewery need do nothing: Foedrum's own `testChanged` line runs `scripts/test-changed.ts`, which reads the change through this code.

## Alternatives considered
- **A fixed list of the test files that read the schemas.** A new reader would be missed until someone adds it to the list; the text reading finds it as the import reading finds a new importer.
