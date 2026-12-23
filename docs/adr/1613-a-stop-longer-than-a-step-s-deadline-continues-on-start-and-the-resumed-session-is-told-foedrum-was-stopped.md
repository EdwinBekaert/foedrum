# 1613. A stop longer than a step's deadline continues on start, and the resumed session is told Foedrum was stopped

Date: 2026-12-07 · Status: Accepted · Amends [0529](0529-an-attempt-lost-because-its-driver-stopped-counts-against-no-attempt-and-the-next-serve-starts-it-again.md) (the next serve starts again an attempt whose deadline passed during the stop, and the session it resumes is told Foedrum was stopped, not that the attempt failed), [0027](0027-supervisor-lost-and-stalled-attempts.md) (a deadline wins over a lease that expired, except one this driver's start expired) and [0555](0555-a-lost-attempt-s-retry-resumes-only-when-no-run-of-it-goes-on-in-this-process.md) (the leases this driver's start expired include those that ran out during the stop) · Amended by [2131](2131-an-attempt-that-cannot-reach-github-at-its-start-waits-and-tries-again-and-spends-no-attempt.md)

## Context
A stop of serve during the day continues by itself ([ADR 0529](0529-an-attempt-lost-because-its-driver-stopped-counts-against-no-attempt-and-the-next-serve-starts-it-again.md)). A stop longer than a step's deadline did not: the supervisor handles deadlines before lost leases (invariant I5), so after a night with the laptop off the next start saw the running attempt as overdue and made the batch Stuck `deadline_passed`, until a person typed `retry`. Five batches went Stuck so on 2026-12-05 and 2026-12-06.
The lease rule must cover a hard kill: on a Windows shutdown or logoff Node gets no signal, so serve cannot record a stop.
Two more things were wrong with the leases a long stop leaves. A lease that ran out before the next start was not in `DriverStart.expired`, so the retry of its attempt started fresh, and it threw the session away. And the resumed session was told that the run "ended before the step was done" and that the attempt before it "failed: the attempt was lost", when nothing failed and its last action may be half done.

## Decision
- **The leases its earlier run left are the start's, whether they ran out at the start or during the stop.** `DriverStart.expired` lists the keys of its owner's leases that are expired and not released when the driver has its lock, the earlier run being dead.
- **The supervisor loses such an attempt before its deadline.** The driver gives it `expiredAtStart`, true for a lease of its own owner whose key is in that list and which this process has not started the attempt under since. `planTick` leaves an attempt with such a lease out of the deadline's `expire`, so the lost rule loses it: it spends no attempt and its retry gets a deadline from now. A lease of another driver, a lease of this driver that its start did not expire, a run of this process under a new lease of a key its start expired (a hung one), and any attempt without an expired lease keep the deadline first. Invariant I5 holds: no wait is left without a deadline, as the retry has a fresh one.
- **An attempt that was scheduled and never started needs nothing new**: it is held with its deadline as it was, and the driver's start gives it a deadline from now (`step.rescheduled`) before it starts it.
- **A check step lost this way runs again from zero**, as after a short stop, and a session that cannot be resumed fails without spending an attempt (`unresumedAfterDriverStop`) and the attempt after it starts fresh.
- **The resumed session is told what happened.** A retry after a stopped driver resumes with the kind `stopped` of `Resumed`: "Foedrum was stopped while this step ran, so your last action may not have finished. Run `git status` to see what the worktree holds, then go on with the step where it stopped and write {doc} as your instructions say." `retryInputOf` gives no input for such a loss, so nothing says failed; the comments made since follow the words as for any resumed session.

## Consequences
- A night with the laptop off costs no hand `retry`.
- A stop longer than the lease and shorter than the deadline resumes the brewer's session too, where it started fresh.
- A driver whose own earlier run left an expired lease it never released is now taken as a stopped one, not only a live lease at the start; the owner's driver lock makes that earlier run dead.
- No event, field or schema changes.

## Alternatives considered
- **Move every running attempt's deadline by the off time, as `continue` does.** It needs the time off, which a hard kill does not record, and an event for each attempt.
- **Make the lost rule win over every deadline.** A lease another driver lost may be of a driver that stalls, so the deadline stays first there.
