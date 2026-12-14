# 1861. `npm run check` refuses a ring of imports that load code in `src/`

Date: 2026-12-14 · Status: Accepted · Amends [0241](0241-each-test-runs-at-the-stage-where-it-pays-the-check-runs-the-test-files-a-change-reaches.md) (the steps of `npm run check`) and [0249](0249-the-push-gate-runs-no-tests.md) (the steps the push gate runs)

## Context
The review of #1851 found three rings in `src/`: groups of modules where, from any one, the imports that load code lead back to it. Two were in `src/engine/` (14 and 9 modules), one in `src/cli/` (5 modules); other issues break them by moving pure code to lower modules.

When node loads a ring, one module in it runs before a module it imports has finished. A module that reads such an import at its top level then finds it not set, and an `export const` throws `Cannot access '<name>' before initialization`. Which module runs first depends on which file the program enters first, so a new import or a new entry point can turn a quiet ring into a crash at start. None has failed so far.

The rings grew one import at a time, and nothing saw them: a review counts them only by hand, and one hid behind a re-export (`fold.ts` imported `ranIn` from `session-resume.ts`, which only re-exported it from `ran-in.ts`).

## Decision
- **A step of `npm run check` refuses a ring in `src/`** (`scripts/check-import-cycles.ts`, after the test-layer guard), so the push gate and CI run it too. For each ring it writes one line naming its modules and what to do, then one line per import inside it, `src/<file>:<line> loads src/<file>`, and exits 1.
- **An import that loads code is any static `import … from`, `export … from` or `import '…'`, except `import type` and `export type`.** Those two are erased whole and load nothing. `import { type A } from` still loads the module: node's type stripping leaves `import {} from` behind, and tsc does the same under `verbatimModuleSyntax`, so it counts. `import()` loads only when it is called, and its promise settles once the module has run, so it closes no ring at load time and is left out. An import written in a comment or a string is left out.
- **A ring is a strongly connected part of the graph of those imports with more than one module, or a module that loads itself.** Only relative specifiers that name a `.ts` file under `src/` are followed; a package loads nothing of `src/`. A specifier that names no `.ts` file, such as `./b.js` (which tsc accepts under `nodenext`) or a folder such as `./sub`, is not followed: node cannot load either from source, so the tests that import such a module fail before a ring through it could matter.
- **No ring is excepted.** A ring is broken, by moving what one module needs into a module none of the ring loads, or by `import type` when only a type crosses; there is no exception list to keep.
- **Only `src/` is read**, the code the package ships; `scripts/` and `test/` are not checked.
- **A script, not Biome's `noImportCycles`.** The linter the check already runs has a rule for import cycles, and on `main` before #1859 it named the same 23 modules in `src/engine/`. Its idea of a load is not this one: tried on Biome 2.6.10, it reports a ring closed only by `import()`, misses one closed by `import { type A } from`, and misses a module that loads itself. It also names a file with a cycle, not each import in the ring.

## Consequences
- A change that closes a ring fails `npm run check` with the imports to look at, at the push and in CI, before it can merge.
- The guard reads the source as text, with comments, strings, templates and regular expressions blanked by the scan the test-layer guard uses (`scripts/source-scan.ts`); an import built in a way that scan does not see is not seen.
- #1860 broke the ring in `src/cli/` and #1859 the two in `src/engine/`, so the step passes on `main` as it lands.
- **An existing Brewery:** nothing by hand. The step is in Foedrum's own `npm run check`, and no default prompt or recipe changes.
