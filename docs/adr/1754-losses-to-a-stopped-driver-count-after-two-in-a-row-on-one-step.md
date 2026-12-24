# 1754. Losses to a stopped driver count after two in a row on one step

Date: 2026-12-10 · Status: Accepted · Amends [0529](0529-an-attempt-lost-because-its-driver-stopped-counts-against-no-attempt-and-the-next-serve-starts-it-again.md) (an attempt lost because its driver stopped counts against no attempt only until its step has lost two in a row; a lost attempt's retry resumes also where an earlier start expired its lease) and [0457](0457-the-limits-are-one-backstop-claude-s-max-turns-a-hung-process-and-a-wall-clock.md) (a Stuck a deadline or a stall causes marks every started attempt it abandons as limit-stopped) · Amended by [2131](2131-an-attempt-that-cannot-reach-github-at-its-start-waits-and-tries-again-and-spends-no-attempt.md)

## Context
ADR 0529 left a bound on the losses in a row as future work. A run that crashes serve (out of memory, a crash reading its output) or stalls the driver's tick past its lease is lost, started again and lost again, and the batch never goes Stuck. A re-review of the pull requests that built the lost-attempt rules found four more places where a session's work was thrown away or time was counted that nobody brewed.

## Decision
- **The third loss to a stopped driver in a row on one step, and each after it, counts against the step's attempts** (`countedAttempts`, `MAX_UNCOUNTED_LOSSES`). The first two count against none. Any attempt of the step that is no such loss ends the run of losses.
- **A lost attempt's retry resumes its session where the lease that ran out was this owner's and either this driver's start expired it or the loss was recorded before this process began**: the run died with an earlier process of the owner, which no longer holds the driver lock. A lease of another owner, and a loss this process recorded for a lease its start did not expire, whose run may still go on, start fresh as before.
- **A Stuck a deadline or a stall causes marks every started attempt it abandons as limit-stopped**, not only that of the step it names, and a retry schedules each such child of a parallel group as a retry, so each resumes its session.
- **A branch tip git cannot read is read once more**; a second failure ends the attempt as a retryable failure naming git's error, so a succeeded attempt's work is not spent on a lost attempt.
- **A lost attempt's brewed time ends at the expiry of its lease**, as read from its reason, and a started attempt whose lease lapsed counts up to that expiry (`brewedMs` takes the expired leases). The hours a driver was down are no brewing.

## Consequences
- A run that keeps bringing its driver down ends Stuck on `attempts_exhausted` after the third loss, where a person decides.
- Three losses of one step with a failure of another kind between them are not in a row, and count as before.
- `foedrum serve`'s live line passes the expired leases of its store; `foedrum brew` and `status --watch` pass none, so a started attempt of a stopped driver still counts to now there until its loss is recorded.
- An existing Brewery need do nothing: no event, field, schema or configuration changes.

## Alternatives considered
- **Count every loss after a total of two on the step.** A failure of another kind between the losses would then not end the run, and a step that recovers would still be closer to Stuck.
- **Drop the check that this driver's start expired the lease.** A lease that lapsed while this process ran would then resume beside a run that may still go on in the worktree; the check that the loss came before this process began keeps that case fresh.
