# 1819. A changed file that tests read by path reaches only the test files that name it

Date: 2026-12-13 · Status: Accepted · Amends [0241](0241-each-test-runs-at-the-stage-where-it-pays-the-check-runs-the-test-files-a-change-reaches.md) and [0525](0525-a-changed-generated-schema-reaches-only-the-test-files-that-read-the-schemas.md) (a change to a fixture or to a file that is not TypeScript reaches the test files that name it, where it reached every test file before). · Amended by [1828](1828-a-change-to-docs-reaches-the-tests-that-read-it-a-folder-named-by-join-parts-included.md)

## Context
ADR 0241 made a change to a file under `test/fixtures/`, or to any file that is not TypeScript outside the docs, reach every test file, since tests read such files by path; ADR 0525 narrowed that for the generated schemas only.
So a change to one brewer prompt under `defaults/` ran the whole suite in green: on 12 December batch 340-1's green changed `defaults/brewers/gauger.md` and ran all 999 test files (20,609 tests) with coverage, 14.4 minutes on the maintainer's laptop, where the tests that read that prompt take seconds (#1819).
A test that reads such a file spells its path, or the path of its folder, in its text, as the schema readers do.

## Decision
- **A changed fixture, or a file that is not TypeScript outside the docs and `schemas/`, reaches the files whose text names it, and the test files whose relative imports lead to one of them** (`namesOf`, `scripts/affected-tests/core.ts`). A text names a file by a path of two segments or more that ends the file's path or its folder's (`defaults/brewers/gauger.md`, `../fixtures/github`), or by the name of the file as one quoted part, or the name of its folder as one quoted part inside a path call (`join`, `resolve`, `new URL`, a `…Sync`, `readFile`, `readdir` or `readFolder` call, as in `join(root, 'brewers')`), since a folder's name alone is too common to count in a command table or a settings key. A path that only holds the folder's name (`defaults/brewers-old`) names nothing.
- **A file no test names reaches no test file.**
- **A change whose reach cannot be read still reaches every test file, saying why**: a path call that names a folder above the changed file (not the top one) as its last quoted part and then a template literal (`'git', \`${name}.json\``), or whose template literal holds a folder of the path before a placeholder (`fixtures/${dir}/x.json`), builds the rest of the path at run time, so no text can be told from one that reads the file (`computedUnder`). A template literal outside a path call is a string of data and builds nothing.
- **The package files, `tsconfig.json` and `scripts/` still reach every test file.**

## Consequences
- A change to one brewer prompt reaches the test files that name it or `defaults/brewers/`, and their importers, in green too, where it reached every test file.
- The text reading may find a file that names another folder of the same name, or a path in a string or a comment; that adds a test file and never leaves one out.
- A test that reads a file through a path its text does not spell, other than by the forms above, is not reached: it spells the path, or the reading learns the form.
- A source file that does spell the folder reaches its importers through the whole chain. `src/engine/brewery-files.ts` spells `brewers`, `recipes` and `lenses/diff` as the folder of a `readFolder` call, so a change to a default prompt, recipe or lens reaches every test that calls `readBreweryFiles` and what imports them, where such a test that spells no path would otherwise be missed; a fixture reaches far fewer files than that.
- An existing Brewery need do nothing: Foedrum's own `testChanged` line runs `scripts/test-changed.ts`, which reads the change through this code.

## Alternatives considered
- **A fixed list of the test files that read each folder.** A new reader would be missed until someone adds it to the list; the text reading finds it as the import reading finds a new importer.
- **Every test file for any change under `defaults/`.** It is the cost this record removes.
