# 1911. A guard's git read its deadline killed is asked again, up to three times in all

Date: 2026-12-16 · Status: Accepted

## Context
The `testsUnchanged` guard reads an attempt's commits with git under a 10 s limit per read (`TIP_READ_MS`), and `testMapOnly` lists the changed files under 30 s (`LIST_MS`). The guard also reads the batch's test map through `testMaps`, under 10 s per read (`MAP_READ_MS`). A read that ran out of time ended the attempt Stuck, blocked on its environment, at the first timeout.
This happened three times in the maintainer's Brewery on 2026-12-15 and 2026-12-16 (#351, #356, #362), each time while check steps ran tests on the same machine, and each time a plain `foedrum retry` went through.
The reads were not timed here: the session that wrote this record could run no git and no timer. So what takes git past its limit is not measured, and the record says only what the three cases share: a machine busy with tests, and a read that passes when asked again later.

## Decision
- **A read whose deadline killed git is asked again with the same arguments and options, at most three times in all** (`rereadingGit`, `src/workspace/git.ts`). The last answer is returned, so a read that times out every time blocks on the environment with git's reason, as before.
- **Only a deadline asks again.** A read that failed for another reason, or that was cut for too much output, is asked once; a read whose signal stopped it is never asked again.
- **Every git read of the `testsUnchanged` guard goes through it**: the guard's own reads, the ancestry questions, and the test-map reads. `testMapOnly`'s listing goes through it too.
- **The test-map reads are wrapped once, in `testMaps`, so every reader of the map gets it** (the guard, the red proof, the check runner, the start refusal, the mutants, `doctor`). The guard's map read is the one that timed out in #351, #356 and #362; a second wrapper for the guard alone would be a second copy of the same map reader, and a read of the map that is slow for the guard is slow for the others on the same busy machine. The cost is that a map read of another reader that keeps timing out reports after three limits, not one.
- **The limit of a read is not raised.** Three asks at one limit help a read that is sometimes slow; a read that takes longer than its limit every time under load still blocks, after three limits instead of one. A longer limit waits for a measurement that shows which read needs it.

## Consequences
- A busy machine no longer needs a person to type `foedrum retry` for one slow read; a read that keeps timing out stops the batch as today, at most three limits later.
- A read can now cost up to three limits (30 s for the guard's reads) before the guard ends blocked.
- The retry sits in git's wrapper, not in the supervisor, so it does not use one of the brewer's attempts.
- Existing Brewery: nothing by hand.

## Alternatives considered
- **End the attempt with a retryable failure for the supervisor to retry.** It uses an attempt of the brewer's `maxAttempts` (2 for the survey) for a read that is not the brewer's work.
- **Retry the whole guard.** It reads again what already answered, many reads in a row, for one that timed out.
- **Raise the limit instead.** Without a measurement it is a guess, and it slows every real failure.
