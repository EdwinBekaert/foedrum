# 1798f. A findings-routed Gauger round on code may correct a line the first round added

Date: 2026-12-13 · Status: Accepted · Amends [0474](0474-a-gauger-round-the-cellarman-sent-back-that-only-updates-older-tests-is-proven-by-passing.md) (a round that removed a line the first round added is proven red) and [1798e](1798e-a-gauger-round-that-starts-on-code-and-adds-a-test-is-proven-by-passing.md) (a round that rewrote such a line is proven red)

## Context
A Cellarman that ends blocked on findings names a test it holds wrong, and the Gauger's next round starts at its tip (ADR 1798d).
That round answers the finding by correcting the test, so it replaces a line the first round added.
Refusing it as a possible weakening sticks the batch: the Cellarman has already shown, with the code, that the line was wrong.

## Decision
- A round the findings of a Cellarman's step sent back that starts on code and adds no test is proven by passing, naming the first round's red tests, though it removed a line the first round added to the same file; its other conditions (ADR 0474, 1798b) hold.
- A round that adds a test and rewrote such a line, a round a Taster's or a mutant step's findings sent back, a round a rewind scheduled, and a round that does not start on code are proven red as before: only the Cellarman's code has shown the line wrong.

## Consequences
- Code: `sentBackOf` and `proveMapped` in `src/checks/mapped-proof.ts`, and `sentFromCellarman` in `src/checks/step-commits.ts`.
