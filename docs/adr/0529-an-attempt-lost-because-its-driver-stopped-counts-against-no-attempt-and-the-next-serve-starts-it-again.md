# 0529. An attempt lost because its driver stopped counts against no attempt, and the next serve starts it again

Date: 2026-12-03 · Status: Accepted · Amends [0027](0027-supervisor-lost-and-stalled-attempts.md) (a lost attempt whose lease ran out with its owner gone is no failure of the attempt), [0127](0127-foedrum-resume-takes-a-running-batch-over-and-continues-its-step-s-session.md) (the retry of an attempt lost under a driver that is gone resumes its session where `foedrum resume` took the batch, though it started fresh), [0117](0117-a-retry-resumes-the-session-of-the-attempt-before-it-in-that-attempt-s-worktree.md) (the retry of an attempt lost to a stopped driver resumes its session, though a lost attempt has no claude report), [0302](0302-a-stopped-attempt-s-end-is-recorded-and-its-retry-resumes-its-session-and-spends-no-attempt.md) (the attempts that count against no `maxAttempts` include those a stopped driver lost) and [0457](0457-the-limits-are-one-backstop-claude-s-max-turns-a-hung-process-and-a-wall-clock.md) (a retry resumes the session of an attempt lost to a stopped driver, as it does after a limit stop) · Amended by [0555](0555-a-lost-attempt-s-retry-resumes-only-when-no-run-of-it-goes-on-in-this-process.md), [1613](1613-a-stop-longer-than-a-step-s-deadline-continues-on-start-and-the-resumed-session-is-told-foedrum-was-stopped.md), [1754](1754-losses-to-a-stopped-driver-count-after-two-in-a-row-on-one-step.md) and [2131](2131-an-attempt-that-cannot-reach-github-at-its-start-waits-and-tries-again-and-spends-no-attempt.md)

## Context
Stopping `foedrum serve` with Ctrl+C while attempts run leaves them to their leases: the driver's `close` stops their runs and records no end ([ADR 0473](0473-a-run-that-ends-after-serve-closed-the-store-keeps-no-out-doc-and-prints-nothing.md)). The next serve expires its owner's leases at its start ([ADR 0033](0033-chaos-tests-effects-found-by-key-and-leases-at-start.md)), and its first tick records each attempt lost (`the attempt was lost: the lease of cellar expired at …`).
A lost attempt counted against its step's attempts, so a step that had used its retries made the batch Stuck on `attempts_exhausted`, and a person typed `foedrum retry <n>` for each. Restarting serve to load merged code is a normal part of a day: on 2026-12-03 two restarts lost four attempts, three of them in batches that then waited unseen.
A retry after a deadline or a hung process already resumes the stopped brewer's session in its worktree ([ADR 0457](0457-the-limits-are-one-backstop-claude-s-max-turns-a-hung-process-and-a-wall-clock.md)); a lost attempt's retry started fresh.

## Decision

### Which losses
- **An attempt lost because its driver stopped** is one whose lease ran out with its owner gone, as `lostBecause` reads it: the reason the supervisor records, `the lease of <owner> expired at <time>`. A loss for any other reason (a crash of the attempt itself, a lost worktree, words the supervisor does not record) is a failure as before.
- The reason text is the mark: no event, field or schema changes. `lostToStoppedDriver` reads an attempt's outcome by it.

### The count
- **Such an attempt counts against no `maxAttempts`**: `countedAttempts` leaves it out, beside those a pause stopped, those a usage limit ended and those a stop abandoned ([ADR 0302](0302-a-stopped-attempt-s-end-is-recorded-and-its-retry-resumes-its-session-and-spends-no-attempt.md)).
- **The first tick of the next serve schedules the step again as a retry**, with no command of a person, however many attempts the step had used, and again after each later restart. A step that fails for another reason still counts as before.
- A loss is never routed along an `onFail` route, as before; a check step is scheduled again the same way.

### The resume
- **A brewer's retry after such a loss resumes its session in its worktree**, whatever its `retryMode`, as a retry after a limit stop does: `afterDriverStop` says the attempt before is such a loss, and `claudeStarted` counts it as an attempt claude started, since its end carries no claude report.
- **Where no session or worktree was recorded**, `resumeOf` says why and the attempt starts fresh. A check step ran no session, so its attempt runs again fresh.
- **The driver resumes on its own only an attempt whose lease its own start expired** (`DriverStart.expired`) and whose loss names its owner, since another driver may have taken the attempt under its own lease after that start: that run died with the earlier run of the same owner, which holds the driver lock. The lease of another driver that ran out may be of a driver that stalled, its run going on in the worktree, so the retry starts fresh, as one after a limit stop that another process ran does ([ADR 0457](0457-the-limits-are-one-backstop-claude-s-max-turns-a-hung-process-and-a-wall-clock.md)); two attempts never run in one worktree. A person's `foedrum resume` stops the run and waits for it to end, so it resumes the session whichever driver lost the attempt.
- **The out doc the cut-off run left is kept**, as after a limit stop: the plan names the copy its runner kept, and `restoreOutDoc` puts it back where the worktree has none.
- **A lost end cannot tell whether claude had started**: the session id is recorded before claude's init, and the repository's setup runs between the two. When the stop came in that gap, claude cannot resume the session and the retry fails with `claude could not resume the session`. That failure follows a loss that spent no attempt, so it spends none (`unresumedAfterDriverStop`), and the attempt after it, with no claude report on its predecessor, starts fresh ([ADR 0117](0117-a-retry-resumes-the-session-of-the-attempt-before-it-in-that-attempt-s-worktree.md)). A failed resume of any other session counts as before.
- **An attempt lost for another reason starts fresh**: its process may still run in the worktree.

### serve says it
- **serve's first lines name the attempts it starts again**: after `brewing for …`, one line `starting again what the last serve cut off: #84 implement #13, #86 green #13` for the running attempts whose leases its start expired. No line when it expired none, and none for an attempt another driver runs.

### Ctrl+C
- **Ctrl+C records no stop of its own.** serve could write each cut-off attempt's end before it closes the store, but the next serve of the same owner expires the leases of its earlier run at its start, so it never waits out a lease; a record would only add a second way to the same end, and none where serve is killed outright, which the lease rule must cover anyway.

## Consequences
- Restarting serve costs no hand `retry`, and a step with no retry left no longer makes its batch Stuck for a restart.
- An attempt that serve crashes on again and again is started again each time without ever counting; a person sees it in the lost lines and the start line.
- The supervisor records every loss of a lease with the same reason, so a live driver's loss reads as a stopped driver's: a driver that stalls again and again, its attempt retried fresh by another driver, is retried without a limit too. The order asks for no count, so no bound is set; a bound on the losses in a row is future work if a batch is seen to loop.
- Outside Windows, claude runs in its own process group, so a serve that dies without closing its driver (a kill, a crash, a closed terminal's hangup) may leave claude running. The next serve then resumes that session in the same worktree beside it, where before the retry started in a new one. Windows ends its runs with the driver (a Job Object that kills on close). The gap is left open: the order asks for the resume, and no check that an earlier run's processes ended is built; it is future work if two runs in one worktree are seen.
- An existing Brewery need do nothing: no event, field, schema, configuration or file changes, so the log it holds reads as before, and from its next serve on a lease that ran out counts against no attempt.

## Alternatives considered
- **A mark on the lost end (`step.finished` field), as `paused` and `stopped` have.** The supervisor already records the reason, so the mark would repeat it; a field would also change the schemas and every writer, for a rule `lostBecause` already reads.
- **Record a stop at Ctrl+C.** See above: no lease wait to save, and a second path to the same loss.
- **Resume only where this process ran the attempt.** No attempt of an earlier process would ever resume, which is the case the order is for.
