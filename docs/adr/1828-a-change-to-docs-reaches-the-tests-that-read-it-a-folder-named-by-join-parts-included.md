# 1828. A change to docs reaches the tests that read it, a folder named by join parts included

Date: 2026-12-13 · Status: Accepted · Amends [0241](0241-each-test-runs-at-the-stage-where-it-pays-the-check-runs-the-test-files-a-change-reaches.md) and [1819](1819-a-changed-file-that-tests-read-by-path-reaches-only-the-test-files-that-name-it.md) (a change to docs reaches the test files that name it, where it reached none).

## Context
ADR 0241 made a change only to docs (`docs/`, a top-level `*.md`) reach no test file, and ADR 1819 kept the docs out of the files read by name.
Five test files read docs: `check-sentence-lines.test.ts` (every page under `docs/design/`), `review-kinds-in-prompts.test.ts` and `taste-tests-red-and-order.test.ts` (`docs/design/recipes/tasting.md` and `docs/adr/`), `secret-scan.test.ts` (`docs/design/security.md`) and `default-nip.test.ts` (`docs/adr/`).
On 13 December batch 340 put two sentences on one line of `docs/design/recipes/tasting.md`; green ran 209 test files and passed, CI failed `check-sentence-lines` on both runners, and the batch spent a pull-request round on it (#1828).
`check-sentence-lines.test.ts` spells its folder as `join(root, 'docs', 'design')`, which none of ADR 1819's forms read, and a page two folders below it is named by no other text.
With docs read by name, ADR 1819's folder path matched any longer path that starts with it: the `src/` comments that cite a page (`docs/design/engine/state-branch.md`) made a change to `docs/design/security.md` reach 853 test files, and `src/engine/limits.ts`'s `'docs/adr'` made an ADR reach 843.

## Decision
- **A change to docs is a file read by name, as ADR 1819 reads any other file that is not TypeScript** (`isReadByName`, `scripts/affected-tests/core.ts`).
- **A `src/` file is no reader of a page**: the package ships `dist/`, `defaults/` and `schemas/`, no docs, so a `src/` file that names a page cites it in a comment or holds its path as data (`mayRead`).
- **A path call whose last quoted parts spell a folder above the changed file, of two parts or more, names that folder whole** (`join(root, 'docs', 'design')`, in either quote), since it reads every file below it; parts that go on past the folder (`'docs', 'design', 'humans', 'a.md'`) name another file.
- **A folder path names the folder only where no name follows it**: `docs/design/engine/git.md` names that file, not every file of `docs/design/`; a placeholder may follow it (`fixtures/github/${name}.json`), as before.
- **A text that builds a path under a folder above the file at run time and also names the file is reached by that name**, so it no longer makes the change reach every test file (`check-sentence-lines.test.ts` both names `docs/design` and builds `docs/design/${name}`).

## Consequences
- Measured on this checkout through `affectedByChange`, green's and the check's reach alike: a change to `docs/design/recipes/tasting.md` reaches 43 test files, `docs/design/security.md` 24, `docs/adr/0482-….md` 11 and `README.md` 30, each with the five readers above where they read the file; it reached none.
- A test that names another file in the folder of a changed file (`defaults/brewers/brewmaster.md` for a change to `gauger.md`) is no longer reached by it; it reads that other file.
- A `src/` file that read a page at run time would be missed; none does, and the published package could not.
- An existing Brewery need do nothing: Foedrum's own `testChanged` line runs `scripts/test-changed.ts`, which reads the change through this code.

## Alternatives considered
- **A fixed list of the test files that read docs.** A new reader would be missed until someone adds it; the text reading finds it.
- **Every test file for a change to `docs/design/`.** The cost ADR 1819 removed, for a reach of a few dozen files.
