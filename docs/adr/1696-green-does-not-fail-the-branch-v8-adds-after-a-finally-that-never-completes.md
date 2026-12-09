# 1696. Green does not fail the branch V8 adds after a finally that never completes

Date: 2026-12-09 · Status: Accepted · Amends [0274](0274-the-red-proof-reads-line-coverage-of-the-change-and-a-test-map-not-test-names.md) (a line whose every branch must have been taken: the one V8 adds after a `try` that never completes is not one)

## Context
[ADR 0274](0274-the-red-proof-reads-line-coverage-of-the-change-and-a-test-map-not-test-names.md) fails a changed line whose LCOV `BRDA` records show fewer branches taken than there are (`src/checks/uncovered.ts`).
V8 gives a `try { … } catch { … } finally { … }` whose try block and catch block every path return or throw an extra branch for the spot after the statement, which no code can reach, with 0 hits, on the `finally` line.
Brewery #262 (foedrum#1679) measured it at d5fd0b240: `answerHint` in `src/cli/commands.ts` has every path tested, yet LCOV holds `BRDA:755,45,0,0` and green failed on line 755 as "branch not taken".
The batch used up green's attempts on it and was sent back twice, and the Cellarman rightly found nothing to change.

LCOV alone cannot tell that branch from a real one: a `try` whose catch falls through into the finally and on to the next statement has the same `BRDA` shape on its `finally` line, and there the untaken branch is real.
Only the file's text shows whether the statement can complete.

## Decision
- Before it judges the lines, green's check reads each changed file of a code area as the tip has it, and `withoutAfterFinally` (`src/checks/after-finally.ts`) counts one untaken branch as taken on a line that is the `finally` of such a `try`. It runs on each LCOV report before the reports merge, and on no Cobertura report, and it reads only a `.js`, `.mjs`, `.cjs`, `.jsx`, `.ts`, `.mts`, `.cts` or `.tsx` file: another language with the same brace shape is not V8's.
- A line is that when all of these hold: the `finally` keyword is on it (a comment, a string, a template or a regular expression holding the word does not count); the `try` has a catch; the try block and the catch block each have a `return` or `throw` statement of their own, not one inside a nested block or after an `if` or `else`, so that every path ends there; the line holds nothing but the catch's closing `}`, `finally` and the finally block's `{`, since V8 writes a catch that never ran as a range ending on its line, with no branch after the `finally`; and exactly one branch on the line is untaken.
- A line with two untaken branches, or whose try block or catch block can fall through, keeps failing, as does every other line, an `if` with an untaken arm included.
- A file the check cannot read (missing, past 16 MiB, not a plain file) is judged as before.
- The text is read by a small scanner of JavaScript and TypeScript in one linear pass: no parser is a dependency of Foedrum, and a line the scanner misreads fails as it did.
- `docs/design/checks/test-map.md` states the rule, and the tests pin it on the LCOV node wrote for the `answerHint` shape and for a catch that falls through.

## Consequences
- A `finally` that no test can reach past no longer costs a batch its green attempts.
- A `try` whose blocks end in an `if`/`else` that returns on each arm is not recognised: it fails as before, and the Cellarman rewrites the block to end in a `return` or `throw`, or adds the test the report shows is missing.
- Only an LCOV report is read this way; coverlet's `condition-coverage` is not judged by it, since C# shares the syntax but not V8's branch.
- An LCOV that another tool wrote (istanbul) is read the same way, though it adds no such branch: a single untaken branch on such a `finally` line is excused there too, which the report alone cannot tell apart.
- The printout of `scripts/test-changed/core.ts` keeps its own copy of the branch rule and still names the line; the check step decides.
- **Existing Brewery:** none; the check reads the files from the worktree it already has.

## Alternatives considered
- **Decide from LCOV only (a `finally` line with one untaken branch):** it would also pass the real untaken branch of a catch that falls through, which the recorded LCOV of both shapes shows.
- **Decide from V8's branch offsets:** LCOV carries a block and a branch number, not an offset, and keeping them would change `CoveredLine` and the merge by higher count for a rule the text decides.
- **Ignore every `finally` line's branches:** the narrowest rule that is sure is better, since a real untaken branch there is a missing test.
- **Read the file with the TypeScript compiler:** it is a development dependency only, and the scanner needs only the statements of two blocks.
