# 2131. An attempt that cannot reach GitHub at its start waits and tries again, and spends no attempt

Date: 2026-12-22 · Status: Accepted · Amends [0335](0335-a-batch-that-keeps-failing-is-marked-after-an-hour-and-stuck-when-a-reading-hides-its-deadline.md) (an hour of these failures marks a brewing batch and never makes it Stuck), [0028](0028-brewer-runner-outcomes-environment-and-test-first.md) (a process that could not start because GitHub could not be reached is retried), [1754](1754-losses-to-a-stopped-driver-count-after-two-in-a-row-on-one-step.md) (an attempt that could not reach GitHub neither counts nor ends a run of losses), [0248](0248-a-retry-is-told-why-the-attempt-before-it-failed.md) (the retry of such an attempt is told why the attempt before the first of them failed), [0154](0154-lane-labels-on-the-order-s-issue-and-the-status-comment-s-path-line.md) (the path lists only the first of a run of such attempts), [0435](0435-a-driver-moves-an-unstarted-attempt-s-deadline-on-a-round-that-dismisses-every-finding-needs-no-commit-and-a-brewer-may-git-rm.md) (a driver also moves an unstarted attempt's deadline on while its batch waits, not only when it first takes the batch), [0526](0526-a-brewery-caps-how-many-check-steps-run-at-once.md) (the check of a batch that waits holds no other check back, and a start that fails because GitHub cannot be reached does not run its deadline out) and [1399](1399-foedrum-status-counts-the-check-slots-as-the-driver-does-and-names-the-cap-serve-runs-with.md) (`foedrum status` does not know of a wait, so it can place a check behind one the driver passes over)

## Context
An attempt reads GitHub before its brewer runs: the driver fetches to make its worktree and to merge the base, and the brewer's preparation reads the issue.
A network outage of a few minutes failed these, which spent the step's attempts, sent a check back along `onFail`, or left the batch Stuck until a person retried it.

## Decision
- **What counts.** A failure while an attempt gets its worktree or checkouts, merges the base or prepares its brewer, that says GitHub was not reached: no connection, a name that does not resolve, a timeout or a server error, in the words gh, git, ssh and the GitHub client write (`src/github/unreachable.ts`).
  A missing login, an answer of 401, 403 or 404, a rate limit and any other failure end as before, though gh words a missing login as it words no connection: gh's own reason decides.
  A fetch of the base that its effect's deadline ends counts as a timeout, and a merge that runs past it does not.
  A partial clone fetches a file it lacks when a git command first needs it: when that fetch does not reach GitHub, the failure says the fetch's reason in place of git's first line, and counts.
  A commit an attempt starts at is not taken for gone when the fetch of it cannot reach GitHub.
- **A read before a start, while the batch waits**, that cannot reach GitHub makes it wait again, so it is no failed reading.
- **The attempt ends `failed` with `unreachable: true`.** It is scheduled again as a retry. It counts against none of the step's attempts and takes no `onFail` route.
- **The retry is what the first such attempt was.** It resumes the session, and is told the failure, that the first attempt that could not reach GitHub would have, since none of them ran.
- **The batch waits before the next try**: 30 seconds, then twice as long each time, up to 10 minutes. It starts none of its attempts meanwhile; other batches go on. The attempts of a group that fail side by side are one try.
- **The wait does not count against the deadline.** `take` gives the scheduled attempt a deadline that starts when the wait is over.
- **An hour of failures marks the batch and never makes it Stuck.** While a batch waits, each tick counts as a failure of its drive, not as a failed reading, so `batch.failing` is recorded after an hour and the tries go on. Its summary says why GitHub was not reached.
- **The wait ends** once a try works: a brewer's process runs or its repository's setup does, an attempt of another kind starts, or the attempt ends another way. It also ends when the batch is paused or no longer brewing, or another driver takes it over. The next failure waits 30 seconds again, and the mark goes with the next clean tick.
- **The wait is a running driver's own.** A restart tries at once and waits short again.

## Consequences
- The wait is a written exception to "every wait has a deadline": the driver says each wait and why (`waiting_for_github`), the status comment's path shows the failed try, and after an hour the mark shows there and in `foedrum status`.
- The log grows by the events of each attempt a try starts, one for a step that is no group, so at most six such attempts an hour once the wait is at its longest.
  The status comment's path lists only the first of a run of them, so an outage does not grow the comment.
- Under the Brewery's cap on check steps, `foedrum status` and the watch board can place a check behind the check of a batch that waits, which the driver passes over.
- A restart during an outage makes the mark later, as ADR 0335 says of its hour.
- A failure whose words are not among these ends as before.
- The driver's other reads of GitHub keep their own retries, and an attempt that fails while its brewer runs spends an attempt, as before.
- A read before a start, such as that of a claimed order's issue, of a batch that does not wait yet is one of those: it is tried again at each tick as a failed reading and the step's deadline runs on, so a long enough outage still makes the batch Stuck, as ADR 0335 says.
- An existing Brewery need change nothing by hand. An older Foedrum cannot read a state branch that holds `unreachable`.

## Alternatives considered
- **Run the same attempt number again.** An attempt's worktree and branch are named by its number, and are not made twice.
- **Record the wait in the log.** It would keep the wait over a restart, where a try at once costs one request.
- **More attempts for every step.** A real failure would be tried more often too, and an outage longer than the attempts would still stick the batch.
