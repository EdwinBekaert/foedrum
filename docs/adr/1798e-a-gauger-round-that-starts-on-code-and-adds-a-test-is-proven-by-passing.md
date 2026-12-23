# 1798e. A Gauger round that starts on code and adds a test is proven by passing

Date: 2026-12-12 · Status: Accepted · Amends [1798b](1798b-a-gauger-round-that-starts-on-code-and-changes-only-tests-or-nothing-is-proven-by-passing.md) (a round that starts on code may add a test) and [0474](0474-a-gauger-round-the-cellarman-sent-back-that-only-updates-older-tests-is-proven-by-passing.md) (a sent-back round that adds a test is proven red only when it did not start on code) · Amended by [1798f](1798f-a-findings-routed-gauger-round-on-code-may-correct-a-line-the-first-round-added.md), [1897](1897-a-gauger-round-a-mutant-step-sent-back-that-adds-a-test-is-proven-by-a-test-killing-a-survivor.md), [1968](1968-a-findings-round-on-code-that-updates-older-tests-may-edit-a-kind-s-test-and-a-helper.md), [2015](2015-a-sent-back-round-proven-by-passing-is-refused-for-a-skip-its-change-adds.md), [2144b](2144b-a-test-a-round-moves-to-another-file-is-no-added-test.md) and [2213](2213-a-later-gauger-round-on-code-may-strengthen-tidy-or-show-a-mistake.md)

## Context
A Gauger round that starts on code, such as a survivor round of a mutant step or a round after a blocked Cellarman's tip (ADR 1798d), runs its tests against code that is already written.
A test it adds passes there, so asking it for a failing test sends it to write one that does not hold.
The first round's red tests, which still show the behaviour missing, are what the red proof relies on.

## Decision
- A sent-back round that starts on code and added a test is proven by passing, naming the first round's red tests as `output.shownBy`, when every file of its own change lies in a test area of the test map (one the base holds, one the step added, or a new one) and checks 1, 2, 3 and 5 hold: a load error, or a skip in a line the round added, still refuses it.
- A round that added a test and changed code or a file outside every test area, one that rewrote a line the first round added, and one that did not start on code are proven red as before.
- A round that changed a test file of a kind the test check does not run is proven red too: a kind's run names no test, so only its failing shows the behaviour missing.

## Consequences
- Code: `judgeMapped` in `src/checks/red-proof.ts` and `sentBackOf`'s round in `src/checks/mapped-proof.ts`.
