# 1385a. A lister prints the src files no unit, property or chaos test imports

Date: 2026-12-04 · Status: Accepted · Amends [0540](0540-green-runs-the-tests-closest-to-the-change-and-the-pull-request-s-ci-stays-the-full-gate.md) (names the aim its last consequence points at and a command that lists what is left)

## Context
ADR 0540 gives a changed code file that no test imports itself its whole chain at green, and counts about 25 such files under `src/`.
Each of them makes a green slower and runs far tests for a change that one near test would cover, until a test imports it (#1385).
Nothing lists them: to find them one reads every import by hand.

## Decision
- **The aim**: a unit, property or chaos test imports each file under `src/` itself, so green's closest tests never fall back to the chain.
- **The lister**: `node scripts/affected-tests.ts --untested` prints, sorted, one per line, each `src/` file for which green's direct reach (ADR 0540) finds no test file, from the whole working tree and not from a change. `untestedFiles` in `scripts/affected-tests/core.ts` reads the imports as green does, with the same functions, so its list is exactly the files green falls back for. A file that only a module, a test helper or an integration test imports is listed. The script refuses `--untested` together with `--real-claude` or `--all`, so no option is dropped without a word.
- **Its option** is read by `affectedArgsOf` in the same core, which refuses an option it does not know.
- **`src/cli/main.ts` is the one exception**: the test-layer guard (ADR 0086) refuses an integration test or a helper that names it, run or imported, so no test can import it. A string in a unit test's fixture that names it counts as an import, as it does for green, so it is not listed; the aim does not ask for a test of it.

## Consequences
- Green's reach and `npm run check`'s are unchanged: `untestedFiles` shares green's direct reach and does not alter it.
- A string or a comment that holds an import of a file counts as an import, so a file only that names is not listed: the list can leave out a file, never list one a test imports.

## Alternatives considered
- **A unit test that fails when a `src/` file has no test importing it**: a new safeguard that would fail until every file had one, so the tests that give them one could not land side by side.
- **A script of its own with a core of its own**: it would read imports a second way, and its list could drift from the files green falls back for.
- **Reading imports more strictly than green**: its list would then differ from the files green falls back for.
