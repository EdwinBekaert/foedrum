# 2421. A survivor round whose tests pass on the code passes over the Cellarman

Date: 2026-12-31 · Status: Accepted · Amends [0366](0366-deep-brew-builds-a-change-that-can-reach-a-lot-through-every-diff-lens-and-a-blocking-brett-step.md) (a survivor round reaches the Cellarman only when a test of it fails on his code), [2127](2127-a-batch-gets-one-mutants-send-back-and-nothing-in-its-round-sends-it-back-again.md) (a round red let go on goes past the Cellarman's step too) and [0514](0514-a-round-that-commits-nothing-skips-the-steps-that-already-checked-its-tree.md) (a step whose last run stands may be passed over before it starts, not only the steps after it)

## Context

Brett's survivors go back to the Gauger, who adds or strengthens a test for each.
A test that kills a mutant passes on the code by design, and the red proof shows it before the Cellarman's step is reached.
The Cellarman then started a session with no failing test to make pass.

The Brewery's log since 16 December holds 181 such runs, after a round whose tests all passed on the code.
173 of them committed nothing.
Of the other 8, four were lost attempts, two ended blocked or refused with nothing kept, and two made a small tidying commit.
Every run that had real work, 45 of them, followed a round with a test that failed on the code.

## Decision

After a survivor round whose tests the red proof saw pass on the code, or that it let go on because no test killed a survivor, the batch passes over the Cellarman's step and goes to the step after it.
The Finer, the checks and the reviews after it run as before.

The engine decides it from the red proof's own record, so no model is asked.
The batch records a `step.skipped` with `stands: true`: the step ran before, and what it left stands.
The status comment and the merge brief say the step was not run again and why.

The Cellarman runs when a test of the round fails on the code, when his step never succeeded in the batch, when a rewind took his code back, and in every other round.

## Consequences

No quality check goes: the round's tests are still proven, read by the Taster of the tests, and run by green.
Two small tidying commits in 181 runs are what is lost, and the Finer still reads the change.
On past batches of 1,500 to 2,500 changed lines it saves about 5 minutes and 0.7M tokens each, an estimate from replaying the log.
A Brewery changes nothing, and a recipe of its own with a red proof and a Brett step gets the same rule.
