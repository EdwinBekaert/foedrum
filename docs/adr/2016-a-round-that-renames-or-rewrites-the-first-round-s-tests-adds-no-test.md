# 2016. A round that renames or rewrites the first round's tests adds no test

Date: 2026-12-19 · Status: Accepted · Amends [1798f](1798f-a-findings-routed-gauger-round-on-code-may-correct-a-line-the-first-round-added.md) (a round that corrects a first round's line adds no test) and [1702](1702-a-test-the-report-places-at-no-line-is-an-older-one-when-a-changed-test-file-quoted-its-name-at-the-round-s-start.md) (an unplaced test is older when a file declared its name at the start) · Amended by [2144b](2144b-a-test-a-round-moves-to-another-file-is-no-added-test.md) and [2213](2213-a-later-gauger-round-on-code-may-strengthen-tidy-or-show-a-mistake.md)

## Context
Node's TAP report gives a passing test no line, so the red proof read a test by its name: a name no file declared at the round's start counted as an added test.
A round that only renamed the first round's tests, or rewrote their cases under new names, therefore added a test by that reading, was dropped as a sent-back round because it also removed a line the first round added, and was refused for having no failing test.
A Gauger round the Cellarman's findings sent back on code stopped there, and the batch needed a rewind by hand.

## Decision
A test is added only by a net new line that opens a `test(` or `it(` call.
A test file whose change removes such a line and adds no more of them than it removes adds no test: a test placed in it, or a name only its added lines declare, is an edited one.
The reading of the lines is the one a kind's test file already has (`TEST_OPENING`).
A round the Cellarman's findings sent back on code that only edits or renames tests the batch's earlier rounds added is then proven by passing, naming the first round's red tests.
A round that adds a net new `test(` or `it(` call keeps the proof of an added test, and a round that is not on code and rewrites a line the first round added stays refused, as a possible weakening of the first round's red tests.

## Consequences
- No Brewery has to change anything by hand: this is a rule in the red proof's verdict, with no new key or file.
- A round a mutant step sent back keeps the kill proof of a net new test; a rename in it adds none, so it owes no kill.
- The reading counts opening lines, so a file that drops one test and adds another in its place reads as a rename: a mutant round that does so owes no kill.
- Code: `testsAddedBy` in `src/checks/red-proof.ts`.
