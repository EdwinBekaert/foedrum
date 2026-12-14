# 0543. A retry of a push the remote refused pushes once more

Date: 2026-12-04 · Status: Accepted · Amends [0507](0507-a-first-push-over-an-ended-batch-s-bottle-branch-goes-by-lease-and-a-branch-another-holds-or-a-refusal-stops-the-batch.md) (a refused push is recorded for good, and a retry does not push again) · Amended by [1758](1758-limits-hold-answers-and-continued-stuck-orders-held-pushes-retry-ci-step-named-counts-live.md)

## Context
ADR 0507 records a push the remote refuses (`! [rejected]` or `! [remote rejected]`) as `rejected` on the push and Sticks the batch, blocked on the environment. It says the push is recorded for good, so `foedrum retry` pushed nothing, and the way out was to cancel and order the issue again, which brews the whole batch from the start. A refusal can be one-off, such as a `cannot lock ref` or a branch that appeared between the check and the push (`fetch first`), and one more push would have done.

A review of #1394 also found that `knownCommits` left out the tip a push found `held` and the tip it `replaced` (ADR 0507): a summary naming either, as a commit id, was left out as if it looked like a secret (ADR 0088).

## Decision
- **A retry of a push the remote refused pushes once more.** The Stuck reason of a refused push, `blocked` on the environment, carries `pushRejected`. A `foedrum retry` on it counts on the batch (`pushRetries`), and the push of the round is then due again under a key of its own, `push.again.<n>` for the `n`th retry (`push.<round>.again.<n>` after the first round), since an effect applies once per key (invariant I4). It is the same push: it reads the remote branch, scans, and pushes or replaces as the first did. Every reader of a push (`recordedPushes`, `latestPush`, the merge brief, `knownCommits`) takes the latest retry's push for the refused one, as it takes the push after an allowance (ADR 0420).
- **A retry pushes the round it was run in.** The retries are counted over the batch's life, and a retry is still to push only when its number is past the latest retry any round's push recorded: a later round's first refusal, after an earlier round's retry, stops the batch until a person's retry of its own.
- **A second refusal stops the batch again.** The retry's push records its own `rejected` reason, and the batch is Stuck on it with that reason, not the first; each further retry pushes again under the next key.
- **A `held` push is not retried.** The branch stays as ADR 0507 decided: a person deletes it, cancels the batch and orders the issue again. A retry on it pushes nothing.
- **The `Next:` line says what retry does.** The status comment's `Next:` line, and `foedrum stuck`, say that `foedrum retry` pushes the branch once more at a refused push.
- **`knownCommits` counts a push's `held` tip and its `replaced` tip** as the batch's commits.

## Consequences
- A one-off refusal costs one `foedrum retry`, not a new brew of the whole batch.
- Nothing must change by hand in an existing Brewery. A batch already Stuck on a refused push, recorded before this change, has no `pushRejected` in its reason: its `foedrum retry` pushes nothing, as before, and its way out is to cancel and order the issue again. A new refusal carries the mark.
- A refusal that git reports with no `! [rejected]` line, such as a failure of the transport, still throws and fails the effect as before (ADR 0507): the retry covers a refusal the remote answered.
