# 1639. A Gauger round a rewind with a note scheduled is proven by passing when it only updates tests

Date: 2026-12-07 · Status: Accepted · Amends [0474](0474-a-gauger-round-the-cellarman-sent-back-that-only-updates-older-tests-is-proven-by-passing.md) (the round a rewind scheduled is no longer always proven red) and [0528](0528-a-gauger-round-that-only-updates-tests-is-proven-by-passing-whoever-sent-it-and-the-tests-guard-hands-over-to-the-gauger.md) (a rewind's round joins the rounds proven by passing) · Amended by [1702](1702-a-test-the-report-places-at-no-line-is-an-older-one-when-a-changed-test-file-quoted-its-name-at-the-round-s-start.md), [1798b](1798b-a-gauger-round-that-starts-on-code-and-changes-only-tests-or-nothing-is-proven-by-passing.md) and [1937](1937-a-gauger-round-red-sent-back-is-the-round-red-refused-and-a-round-a-route-sent-back-after-a-rewind-to-a-later-step-is-a-sent-back-round.md)

## Context
After green failed on the merged tree of Brewery #221 (foedrum#1613), main's change had removed a helper the batch's new tests called, and a person rewound the batch to the Gauger with a note to rewrite those tests on `eventBuilders`. The Gauger did so, in one file, and the red proof refused it: no test failed, because the behaviour was built already. The batch went Stuck twice more and a hand rewind to green was needed each time.

Two things kept the round out of the rule of ADR 0474 and ADR 0528:
- a rewind schedules its round with no route, so it was never a round a findings route or a hand-over sent back;
- a rewind starts a new run, so its round was the only success of the run and its own first round, which has no red tests before it to keep.

The rewritten test declarations counting as added tests was not the cause: a rewrite that keeps a name is already no added test.

## Decision
The round a person's rewind with a note scheduled (a retry or an answer of it included) is proven by passing, as a round a findings route sent back is, when a round of the step succeeded before the rewind. The conditions stay: only test-area files that the base holds or the batch added, at least one changed file, no test added, no skip in an added line, no code.

The tests it shows the behaviour missing by are those of the latest success of the step before the rewind. It has no first round to keep: the rewind asked for a rewrite of the batch's own tests, so removing a line the first round added is no weakening, and that check does not apply to it.

A round a rewind with no note scheduled, a rewind with no success of the step before it, a later round of the step that no route sent, and a round of another step than the one the rewind went to are proven red as before, as is any round that adds a test or changes code.

## Consequences
- A rewind with a note to rewrite tests needs no person to rewind again to green.
- The note, which the Gauger reads as its own input, is what marks the round: a rewind with no note says nothing of what the Gauger should do, so its round must still show a failing test.
- A rewind round that adds a test is still proven red, so a rewrite that also adds a test needs a failing one.
- The dry-hop and nip recipes have no red step and are untouched.

## Alternatives considered
- **Go straight to green after a rewind with a note.** It would skip the check that the rewrite changed only tests and added none.
- **Prove every rewind round by passing.** A rewind with no note may ask for new tests, which a passing run cannot show are red.
