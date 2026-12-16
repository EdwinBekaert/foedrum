# 1897. A Gauger round a mutant step sent back that adds a test is proven by a test killing a survivor

Date: 2026-12-15 · Status: Accepted · Amends [0474](0474-a-gauger-round-the-cellarman-sent-back-that-only-updates-older-tests-is-proven-by-passing.md) (a round that adds a test is no longer always proven red) and [0528](0528-a-gauger-round-that-only-updates-tests-is-proven-by-passing-whoever-sent-it-and-the-tests-guard-hands-over-to-the-gauger.md) (a round a mutant step's findings sent back that adds a test is proven by a kill, not by failing on the code) and [1798e](1798e-a-gauger-round-that-starts-on-code-and-adds-a-test-is-proven-by-passing.md) (such a round that starts on code is proven by a kill, not by passing)

## Context
When Brett's mutants survive, the batch goes back to the Gauger, whose round adds the tests that should kill them. Such a test passes on the code by design and fails only on the mutant. The red proof asks a Gauger round for a failing test, except a round that only updates older tests and adds none, so it refused every such round: "no test fails, so none shows the behaviour missing". It happened four times (#347, #358 and twice #352 on 2026-12-14 and 2026-12-15), and each needed the consultant to rewind to green at the Gauger's tip by hand.

## Decision
- **A kill is the proof.** A Gauger round a mutant step's findings route sent back that adds a test, whether or not it started on code, is proven with checks 1, 2, 3 and 5 of the red proof and a new check in place of check 4: every new test passes on the round's code, and at least one new test fails on a survivor.
- **The survivors** are those of the latest finished attempt of the mutant step the findings route came from. The engine applies each one's recorded one-line edit in a scratch tree of the round's tip, as the mutant step does, and runs the repository's test check there (its `testFiles` line over the step's changed test files, when it has one). A new test that fails there killed that survivor.
- **A test that kills nothing is reported.** The verdict's `output.shownBy` names the new tests that failed on some survivor and `output.killsNoMutant` those that failed on none; the round is proven while any new test kills one.
- **Otherwise the round is refused, not retried:** a test, new or older, that fails on the round's own code, or no new test that kills any survivor.
- **A rewrite does not waive it:** a round that also removed a line the first round added is judged by the same kill; with no new test it is refused, as a round no mutant step sent. The reason names the first five survivors. A survivor recorded with no edit kills nothing, and a runner given no scratch tree cannot prove such a round.
- **Survivor runs keep the step's time:** as the mutant step's runs do, no survivor run starts within 60 seconds of the red step's deadline, and each is limited to three times one unmutated run in a scratch tree of the round's tip, made once for all survivors and timed with the making of its tree, at least a minute. A run ended by that limit kills, and since no report says which test hung, it kills every new test. A survivor whose edit no longer applies to the round's tip (its recorded line was squeezed or cut), one not started before the deadline, one whose run the deadline cut and one whose run did not run (a scratch tree that could not be made, a setup that failed) are unjudged: when no new test kills another survivor, the step is Stuck naming them, never refused, since an unjudged survivor may be the one a new test kills.
- **Any other route is unchanged:** a Taster's, the Cellarman's and a failed route's round are proven as before, and a round that only updates tests stays proven by passing.

## Consequences
- A Brett-sent round needs no rewind. It costs one unmutated run of the test check and one per survivor with a recorded edit, each in a scratch tree, after the round's own run; none runs when a test already failed on the code. A stop of the attempt during them ends it cancelled, so a pause is recorded as one.
- The scratch tree is of the round's tip, where the new test was written, not of the commit Brett tested. An edit that no longer applies there (the round changed that line) is unjudged, as above.
- The red proof asks of a round that adds no test what it asked before. A kind's run names no test: a round whose only new tests are in a kind has none to kill with, and a kind's run that fails refuses the round as a test that fails on its code.
- The only baseline of a kill is the round's own run in the red worktree. A new test that fails in every scratch tree, though it passes there, counts as a kill; the pull request's checks, on a clean checkout, are what find such a test.
- `step.finished`'s `output` of the red proof may hold `killsNoMutant`.
- **Brewery migration:** none: the engine restarted with a pull reads the new rule.

## Alternatives considered
- **Rewind to green at the Gauger's tip, as the consultant did:** a person's hand for a round that is right by design.
- **Prove the round by passing, as a round that only updates tests:** nothing would show the added test kills anything, so a test that asserts nothing would pass.
- **Run each new test alone against each survivor:** the engine does not know a test's file or how to run it alone in every repository; one run of the step's test files per survivor reads each new test's result from the report.
