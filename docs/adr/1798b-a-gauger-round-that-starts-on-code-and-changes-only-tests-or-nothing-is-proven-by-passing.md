# 1798b. A Gauger round that starts on code and changes only tests, or nothing, is proven by passing

Date: 2026-12-12 · Status: Accepted · Amends [0474](0474-a-gauger-round-the-cellarman-sent-back-that-only-updates-older-tests-is-proven-by-passing.md) (a round that changed nothing may be proven by passing) and [1639](1639-a-gauger-round-a-rewind-with-a-note-scheduled-is-proven-by-passing-when-it-only-updates-tests.md) (a rewind with no note may schedule such a round) · Amended by [1798e](1798e-a-gauger-round-that-starts-on-code-and-adds-a-test-is-proven-by-passing.md), [1937](1937-a-gauger-round-red-sent-back-is-the-round-red-refused-and-a-round-a-route-sent-back-after-a-rewind-to-a-later-step-is-a-sent-back-round.md), [1968](1968-a-findings-round-on-code-that-updates-older-tests-may-edit-a-kind-s-test-and-a-helper.md), [2124](2124-a-fix-round-holds-the-blocked-round-s-commits-and-may-ask-for-the-base.md), [2144b](2144b-a-test-a-round-moves-to-another-file-is-no-added-test.md) and [2213](2213-a-later-gauger-round-on-code-may-strengthen-tidy-or-show-a-mistake.md)

## Context
ADR 1798a gives each Gauger round its own range, so the code the Cellarman wrote between two rounds is in none.
A round that starts on that code (a findings route or a rewind to the Gauger put it there) often has nothing left to test: the person or the Taster only asked the Gauger to look again, and it changed nothing, or updated two older test files that then pass.
The red proof asked such a round for a failing test it cannot write, or ran it as a round with a note only when the rewind carried one.

## Decision
- A round starts on code when the round before it in the step's rounds ends at another commit than the one its worktree started at: commits no Gauger round wrote lie between.
- A sent-back round that starts on code and added no test, whose own range changed nothing, or only files in a test area that the batch's base holds or the step added in an earlier round, is proven by passing, as ADR 0474 says. It names the red tests of the earlier success as `output.shownBy`.
- A round a rewind with no note scheduled is such a round only when it starts on code; a rewind to where the round before ended, with no code, is proven red as before.
- A round that changed nothing and did not start on code is proven red as before. Checks 1, 2, 3 and 5 of the red proof hold for every round: a load error, a skip in an added line, a test file the batch does not hold are refused.

## Consequences
- A rewind round with no note that starts on code is compared with the run's first round, as a round a route sent back is: one that removes a line the first round added is proven red. Only a rewind with a note asks for the batch's own tests to be rewritten (ADR 1639).
- `sentBackRound` names a rewind round with no note only when asked (`withoutNote`), and says `noted: false`; its other callers read it as before.
- Code: `judgeMapped` in `src/checks/red-proof.ts`, `sentBackOf` in `src/checks/mapped-proof.ts`, `sentBackRound` in `src/checks/step-commits.ts`.
