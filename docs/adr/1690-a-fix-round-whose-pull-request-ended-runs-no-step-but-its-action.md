# 1690. A fix round whose pull request ended runs no step but its action

Date: 2026-12-09 · Status: Accepted · Amends [0219](0219-a-failing-check-on-an-open-pull-request-sends-its-batch-back-to-a-fix-step.md) (the fix runs to its end: it now runs no further than the action, and the end is read by what `decide` schedules) and [0025](0025-batch-lifecycle-stuck-reminders-and-rewind.md) (`pull_request.ended` while a fix brews now changes what the batch schedules next)

## Context
[ADR 0219](0219-a-failing-check-on-an-open-pull-request-sends-its-batch-back-to-a-fix-step.md) lets a person merge or close a pull request while its fix round runs: the end is recorded, "the fix runs to its end; the action, seeing the end, pushes nothing, and the batch goes On tap". Nothing read the end before the action, so every step between the end and the action still ran and every route back still fired. A step that went Stuck on the way kept the batch from the action, so its board line said Stuck and its Brewery issue stayed open.
On 2026-12-09, Brewery #248 (foedrum#1308) was sent back from its open pull request, which merged while green waited to start. Green started anyway, its merge of the base conflicted in a file the merged pull request itself had changed, and the batch brewed three more attempts for about ten minutes before it went Stuck on a merged change.

## Decision
- **`fixRoundEnded(batch)`** holds when the batch was sent back from at least one pull request (`sentBackFrom`) and every one of those pull requests has an end recorded (`pull_request.ended`, merged or closed).
- **`decide` schedules the recipe's `openPullRequest` step and no other once `fixRoundEnded` holds**: `schedule` redirects, so a step's success, a route back, a retry, a person's retry, answer, skip or rewind each reach the action, scheduled once. A route back to a step the batch skipped goes on to the action too, instead of making the batch Stuck on a divergence. A parallel group schedules the action when nothing of the batch runs: a child cancelled at its start waits for no sibling that still runs, and the last of them to end schedules it.
- **The driver starts no attempt of such a batch but the action's.** An attempt scheduled before the end is recorded started and finished `cancelled` at its start, with no run and no worktree, and `finish` sends the batch to the action: the cancelled end spends no retry, so a step that had used its attempts does not make the batch Stuck.
- **A brewer attempt already running runs to its end**, as ADR 0219 has it. What its ending does is as before: a success, a retry or a route back reaches the action through `schedule`, but an ending that makes the batch Stuck (needs input, blocked, no route back for findings or a failure, spent attempts, a passed deadline) still does. Cutting it off is not built.
- The action ends without a push, as before, and the batch goes On tap, so a batch whose pull request merged is Done and its Brewery issue's close is due.
- No event, field or schema changes.

## Consequences
- The attempts and tokens a batch spent between the end and the action are no longer spent, except for a brewer attempt that was already running.
- A batch whose fix round ended can still go Stuck on the ending of a brewer attempt that was already running, or of a step that fails for good with no route back, before it reaches the action; only what `decide` schedules is redirected. Sending every such ending to the action is not built.
- An attempt that was only scheduled when the end came is cancelled, so it no longer makes the batch Stuck on its attempts.

## Alternatives considered
- **Check the end in the driver only.** A step that finished after the end would still route back and retry, and a Stuck step would still keep the batch from the action.
- **A mark on the cancelled end, as `paused` has.** The state already says why: the pull request's end is recorded, so `finish` reads it and no field or schema changes.
- **Stop the running brewer attempt at the end.** Out of scope: it needs a stop of a run on a pull request's end, which no path does today.
