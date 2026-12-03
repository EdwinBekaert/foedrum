# 0511. A check killed at the step's deadline is tried again and never sent back along onFail

Date: 2026-12-03 · Status: Accepted · Amends [0069](0069-check-steps-run-the-repositorys-commands-in-an-attempt-of-their-own.md) (a check killed by the step's deadline no longer fails the step without a retry) and [0325](0325-a-step-counts-its-attempts-per-round.md) (an attempt that ended on such a kill is one that read nothing)

## Context
[ADR 0069](0069-check-steps-run-the-repositorys-commands-in-an-attempt-of-their-own.md) ended a check that the step's deadline killed as `failed`, not retryable, so the step's `onFail` route ran as if the code or the tests were wrong.
For the red proof that route is the Gauger, for green the Cellarman.
A kill at the deadline says nothing of the tree: a laptop with several batches brewing can be too slow for the same tests.
The brewer found nothing to change, ended done with no commit, and the batch stopped on a divergence.
Seen on 2026-12-02: the red proof's full test run was killed at its deadline on Brewery #84, #87 and #89 within half an hour, and each needed a person's rewind to red.
A setup killed the same way is already an environment stop (`settleSetup`).

## Decision
Decided on #1335.

- **A check killed at the step's deadline (`timed-out`) ends the step `failed` and retryable, marked `timedOut`,** with the reason `<check> did not finish within the step's deadline`. The step runs again on the same tree while it has attempts: an attempt that ended so read nothing, so it counts as ADR 0325 counts one, at most 3 times since its latest reading.
- **`decide` never sends a `timedOut` ending along `onFail`.** When its attempts are used up the batch is Stuck on `attempts_exhausted` with that reason, so a person's `retry` is the line.
- **A check that exits with a failing code, or is ended by a signal, is unchanged:** it fails the step without a retry and follows `onFail`.
- **A retryable failure without the mark is unchanged:** once its attempts are used up it goes along its route, as before.
- **A setup's timeout, a check that wrote too much output, and a mutant run's timeout are unchanged.**

## Consequences
- A busy machine costs the step its attempts, not a Gauger's or a Cellarman's session, and the batch's Stuck line names the check and the deadline.
- A check that is always too slow for its deadline runs 3 times before the batch is Stuck, each the full deadline.
- The survey's check, Nip's `red` and `green` and a brewer's quick checks settle through the same code and change with it.
- **Migration: none.** The mark is an optional field of a failed outcome, as `overran` and `secrets` are.

## Alternatives considered
- **An environment stop at once, as a setup's:** a person's `retry` after one slow run would be the only way on, though a second run often fits the deadline.
- **A retryable failure with no mark, tried again 3 times and then routed:** the route still ran at last, and a decide test pins that other retryable failures go along it.
