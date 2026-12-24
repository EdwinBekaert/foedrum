# 1968. A findings round on code that updates older tests may edit a kind's test and a helper

Date: 2026-12-18 · Status: Accepted · Amends [0474](0474-a-gauger-round-the-cellarman-sent-back-that-only-updates-older-tests-is-proven-by-passing.md) (every file it changed lies in a test area) and [1798b](1798b-a-gauger-round-that-starts-on-code-and-changes-only-tests-or-nothing-is-proven-by-passing.md) (only files in a test area) and [1798e](1798e-a-gauger-round-that-starts-on-code-and-adds-a-test-is-proven-by-passing.md) (a changed test file of a kind is proven red) and [0430](0430-green-runs-the-changed-test-files-of-the-test-kinds-the-test-check-does-not-run.md) (a sent-back round that changed a test file of a kind counts as one that adds a test) · Amended by [2009](2009-a-sent-back-gauger-round-may-update-a-test-file-any-step-of-the-batch-added-before-it-started.md) and [2213](2213-a-later-gauger-round-on-code-may-strengthen-tidy-or-show-a-mistake.md)

## Context
A batch that rewrites the texts many tests pin sends the Gauger back, on the Cellarman's code, to update older tests.
Two of its rounds were refused with "no test fails, so none shows the behaviour missing" for edits that add no test:
- a round that edited a held integration test, a file of a kind: a kind's run names no test, so the red proof counted any changed file of a kind as an added test, and the kind's run passes on the code;
- a round that edited a held helper in `test/helpers/`, in no area of the map: the proof asks for a test area for every file of a round proven by passing.

Taking the code out to prove such a round red does not help: the Cellarman then rebuilds the code and finds the same older tests.

## Decision
For a round the Cellarman's findings, or its failed route (the guard's hand-over), sent back that starts on code (the Cellarman's code ran in both, and both name older tests to update):
- a changed file of a kind adds a test only when the base or an earlier round does not hold the file, or its change adds more lines that open a `test(` or `it(` call (with a modifier such as `.only` or `.skip`, or none) than it removes, or more lines that skip or narrow a test or a suite (a `.skip`, `.only` or `.todo` modifier on a `test`, `it`, `describe` or `suite` call, or a `skip` or `todo` option, on its opening line or on a line of its own) than it removes, since a kind's run passes on a skipped test; any other edit of a held file of a kind is an older test updated, so the round is proven by passing as one that edits older tests in a test area;
- a held file in a folder named `helpers`, `fixtures`, `__fixtures__` or `__mocks__` that lies in no area of its module is test support: it may be changed in a round proven by passing. A helper in a code area, and any other file in no area, such as a README, still refuse it.

Every other round keeps its proof: the first, one a Taster's or a mutant step sent back, and one that does not start on code. No key is added to the test map, so the Brewery's maps need no change.

## Consequences
- A test declared in a way the line test does not see (a name built by a helper call) is taken for an edit in a held file of a kind; the first round's red tests and the check step's run of the kind still run on it.
- Code: `declaresMoreTests` and `judgeMapped` in `src/checks/red-proof.ts`, `inSupportFolder` in `src/checks/gravity.ts`, `proveMapped` in `src/checks/mapped-proof.ts`.
