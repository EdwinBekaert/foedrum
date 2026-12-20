# 2049. A wait for an evaluation ends without a merge, and does not count against the step's deadline

Date: 2026-12-20 · Status: Accepted · Amends [1896](1896-a-change-of-text-and-code-stops-before-its-pull-request-and-may-hand-its-text-to-split-batch.md) (the wait also ends without the issue closing) and [2006](2006-a-wait-for-an-evaluation-issue-is-not-a-failed-effect-and-serve-says-what-the-order-waits-for.md) (the deadline no longer runs during the wait, and an event records the wait)

## Context
A batch that waits for its evaluation issue waited until that issue closed.
A Brewery issue closes only when every pull request of its batch merged, so an evaluation whose pull request was closed without merging left the order waiting for good.
The open-pull-request step's deadline of 2 hours ran during the wait, while the evaluation may brew far longer.

## Decision
- **An end without a merge ends the wait.** When the latest batch of the evaluation issue is cancelled, or is on tap with its pull request closed without merging, the order waits no more, whether its issue is open or closed.
- **The batch keeps its own text.** A commit on its branch puts the handed-over files back as the batch wrote them, and its pull request holds them.
- **The wait does not count against the deadline.** `step.rescheduled` records `waitingSince` when the wait begins, which holds the deadline, and moves the deadline on by the time waited when it ends. The time the step spends before and after the wait counts.
- **A wait that is over counts.** When the batch's text cannot be put back, the effect fails and the deadline runs again.

## Consequences
- The wait is a written exception to "every wait has a deadline" and to invariant I5: `serve`'s `waits for #<n>` line and the blocked-by link on the order's issue show it.
- An existing Brewery need change nothing by hand, since no file it holds changes: a batch waiting at the upgrade holds its deadline once its driver meets the wait, and one already Stuck on that deadline takes a retry, as before.
- The hold survives a restart, since it is in the log.
- While the wait cannot be read, such as during a GitHub outage, the deadline stays held. The batch is marked as failing after an hour.
- A drop applies only to a sub-order, which an evaluation issue is not, so a drop ends no wait.

## Alternatives considered
- **Read the evaluation batch's state when the deadline is due.** The step would keep a deadline that had passed, and after the wait no time would be left to push.
- **A new deadline of 2 hours when the wait ends.** The time the step spent before the wait would be given again.
