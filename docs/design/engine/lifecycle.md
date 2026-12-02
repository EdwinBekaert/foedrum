# Batch lifecycle

A batch's lane is the state of its state machine: each event moves it, and the guard allows each event only from the lanes it may come from (`rule`, `src/engine/admit.ts`; the lane it leads to, `src/engine/fold.ts`).

```mermaid
stateDiagram-v2
  direction LR
  state "On tap" as OnTap
  [*] --> Ordered: batch.ordered
  Ordered --> Brewing: routed, step.scheduled
  Ordered --> Conditioning: batch.waiting
  Conditioning --> Conditioning: reminder
  Conditioning --> Brewing: step.scheduled
  Brewing --> OnTap: batch.on_tap
  Ordered --> Stuck: past the routing deadline
  Brewing --> Stuck: batch.stuck
  Stuck --> Stuck: reminder
  Stuck --> Brewing: retry, answer, skip, recipe, rewind, lauter, approve
  Stuck --> Ordered: retry, when stuck on routing
  OnTap --> Brewing: its pull request failed, step.scheduled
  OnTap --> Stuck: its pull request failed, no rounds left
  OnTap --> [*]
  Cancelled --> [*]
  note right of Stuck: Ordered, Brewing, Conditioning and Stuck can each be cancelled
```

Brewing → Conditioning between steps comes once a recipe step needs it (ADR 0025); until then a batch enters Conditioning only from Ordered.
A retry of a batch Stuck on routing sends it back to Ordered with a new routing deadline; `recipe` brews it (ADR 0032).
An approve of a batch Stuck as `plan_review` appends `batch.approved`, which the guard admits only for the step, attempt and digest of the plan its review names, then `batch.on_tap` in the same decision, so no reader sees it Brewing between them ([ADR 0281](../../adr/0281-foedrum-approve-signs-off-a-plan-by-its-hash-and-puts-the-batch-on-tap.md)).
A human gate's attempt ends at once, with no plan, and the batch waits Stuck as `plan_review` on it; its approve appends `batch.approved` with that attempt's digest and goes on to the recipe's next step instead of on tap ([ADR 0383](../../adr/0383-rack-archives-finished-batches-and-deletes-old-archive-folders-and-temporary-files.md)).
A lauter of a batch Stuck as `plan_review` appends `batch.resumed` and schedules a fresh attempt of the recipe's step `chosenBy` lauter; when it succeeds the recipe is done and the batch is Stuck as `plan_review` again, on that attempt's plan, so the plan lenses do not run again and only a new `approve` signs it off; a recipe without such a step refuses it ([ADR 0286](../../adr/0286-foedrum-lauter-corrects-a-plan-at-gate-1-in-an-interactive-session.md)).
On tap, it is the one lane where the driver may still record `order.decomposed` for it: once the approved plan's sub-issues are opened, and only for that plan's step and attempt ([ADR 0285](../../adr/0285-an-approved-plan-becomes-brewery-sub-issues-through-the-ledger.md)).

The state machine (`src/engine/decide.ts`) is the core of the command layer: it takes the folded state and one command and returns the events to append, or a refusal ([ADR 0025](../../adr/0025-batch-lifecycle-stuck-reminders-and-rewind.md)).
It handles every step outcome and blocker kind itself, and asks the recipe only where a step leads, through a small interface (`src/engine/recipes.ts`).
Cancelled is terminal, and so is On tap, but for one way out: a batch whose recipe's `openPullRequest` step has `onPullRequestFail` goes back to Brewing along that route when a check fails on its open pull request's head or on its merged tree with a moved base ([ADR 0226](../../adr/0226-a-failing-check-on-the-merged-tree-sends-its-batch-back-to-the-fix-step.md)), or it conflicts with a moved base ([ADR 0244](../../adr/0244-a-conflict-with-the-moved-base-sends-its-batch-back-to-the-fix-step.md)), or someone in `users` asks for changes in a review ([ADR 0382](../../adr/0382-a-review-that-asks-for-changes-sends-a-batch-back-along-its-pull-request-route.md)), or Stuck (`pull_request_failed`) once its rounds are used, when its route's step was skipped by its `when`, when the same head's checks failed again after their one rerun (`rerun`, [ADR 0432](../../adr/0432-a-submitted-review-sends-a-batch-back-and-each-remark-and-failing-check-is-judged.md)), or when a round already went back for the head's failing checks and a failed check has no Actions run to run again (`no_rerun`, [ADR 0508](../../adr/0508-a-failing-check-no-rerun-reaches-needs-a-fix-and-a-reply-gives-each-remark-its-last-disposition.md)) ([open pull requests](../intake/open-pull-requests.md), [ADR 0219](../../adr/0219-a-failing-check-on-an-open-pull-request-sends-its-batch-back-to-a-fix-step.md)).
The admission allows `step.scheduled` from On tap only with such a route, on its open pull request, and `batch.stuck` from On tap only for that reason.
A blocked out doc is recorded as a final failure and routed by its blocker kind ([the out doc contract](../recipes/out-doc.md)).
Rewind is allowed only from Stuck.
A batch Stuck as `failing` offers what a stalled one does; a person's way out takes its mark off, and a batch still failing is marked and Stuck again an hour later ([ADR 0335](../../adr/0335-a-batch-that-keeps-failing-is-marked-after-an-hour-and-stuck-when-a-reading-hides-its-deadline.md)).

The supervisor (`src/engine/supervisor.ts`, one tick of `src/engine/supervisor-loop.ts`, which the commands that run the driver call on their own interval) is the engine's liveness mechanism, with one other way to Stuck: at the end of its tick, a driver makes a brewing batch whose readings have failed for an hour Stuck as `failing` ([drivers](drivers.md), [ADR 0335](../../adr/0335-a-batch-that-keeps-failing-is-marked-after-an-hour-and-stuck-when-a-reading-hides-its-deadline.md)) ([ADR 0027](../../adr/0027-supervisor-lost-and-stalled-attempts.md), [ADR 0250](../../adr/0250-the-supervisor-is-one-tick-the-commands-own-the-interval.md)).
Each tick it turns the due deadlines, the expired leases and the runner's progress signals into engine commands for the state machine, at most one per batch: an attempt past its deadline is expired (Stuck, `deadline_passed`), unless it has not started and a person's pause holds its batch ([pause and continue](../humans/pause.md)) or any usage window is closed, whatever the attempt's family, and the tick reopens first each window whose `reopensAt` has passed ([the usage window](usage-window.md)), or a driver took the batch for the first time in this tick, which gave an attempt of it that has not started a new deadline before the supervisor read it ([ADR 0435](../../adr/0435-a-driver-moves-an-unstarted-attempt-s-deadline-on-a-round-that-dismisses-every-finding-needs-no-commit-and-a-brewer-may-git-rm.md)); an Ordered batch past its routing deadline is unrouted (Stuck, `routing`, [ADR 0032](../../adr/0032-routing-deadline-for-ordered-batches.md)); a due Conditioning or Stuck reminder is repeated; a started attempt whose lease expired is lost and retried while the step has attempts left (else Stuck, `attempts_exhausted`); an attempt whose claude stream has sent no line for the step's `stall` minutes (a hung process) makes the batch Stuck (`stalled`), and a person's retry of an attempt stopped that way or at its deadline resumes its session ([ADR 0457](../../adr/0457-the-limits-are-one-backstop-claude-s-max-turns-a-hung-process-and-a-wall-clock.md)); a batch On tap whose open pull request failed its checks on the head it pushed, or on its merged tree with a moved base, or conflicts with a moved base, or has recorded reviews that ask for changes and have not sent it back, is sent back (`fix_pull_request`, ADR 0219, ADR 0226, ADR 0244, ADR 0382), or, when the round that went back for its failing checks judged them `not-this-changes` with no commit, has them run again once (`rerun_checks`, ADR 0432), unless a pause holds its order or the whole Brewery ([pause and continue](../humans/pause.md)).
Every expired lease is released, except that of a batch's further lost attempt, a child of a parallel group, which the tick keeps for the next tick, where it is lost in turn ([ADR 0168](../../adr/0168-a-parallel-group-runs-its-lens-steps-side-by-side.md)), and that of a lost attempt whose batch's reading threw or whose `lose` threw, which stays for the next tick ([ADR 0328](../../adr/0328-one-batch-s-error-stops-no-other-in-the-supervisor-or-the-drive.md)).
A batch whose reading throws gets no command that tick.
Each command is appended in a transaction of its own, so one that throws is reported and the others go on.
The tick then flushes the state branch, also when it failed, so events a failed push left behind do not wait for the next step boundary; flushes that fail past their deadline (default 10 minutes) are reported, and a `StateBranchStopError` makes the tick reject, so the command that runs the driver stops ([ADR 0250](../../adr/0250-the-supervisor-is-one-tick-the-commands-own-the-interval.md)).
Engine-generated batch ids are `<issue>-<n>` (`src/engine/batch-id.ts`), which always pass `PathSafeId`.

Board lanes are these states: **Ordered · Brewing · Conditioning ⏳ · Stuck 🔔 · On tap**.
Conditioning is waiting with a visible reason ("waiting for lib-core ≥ 2.4.0") and a reminder (default: after 2 days, then every 2 days; configurable per Brewery and recipe, for now one interval per supervisor: [ADR 0027](../../adr/0027-supervisor-lost-and-stalled-attempts.md)) — never silent, but not a failure either.
A sub-order blocked by another has no batch while it waits for that blocker's merge, or for a `release` blocker for a release after that merge ([ADR 0216](../../adr/0216-a-release-blocker-is-done-once-its-repository-is-released-after-its-merge.md)), so it is in no lane and has no Conditioning reason or reminder, unlike the wait for a merge ADR 0013 describes: the intake orders it from the first pass after the merge or the release is recorded, unless a limit or a hold keeps it waiting ([work breakdown](../intake/work-breakdown.md)), and this wait is one of the exceptions to "every wait has a deadline" ([invariants](invariants.md)) ([ADR 0211](../../adr/0211-the-intake-starts-ready-sub-orders-at-their-order-s-rank-once-their-blockers-merged.md)).
A Stuck batch has a reminder as well, with the same default.
An Ordered batch waits to be routed by a routing deadline (default 1 hour); past it, it is Stuck on routing ([ADR 0032](../../adr/0032-routing-deadline-for-ordered-batches.md)); `foedrum serve` routes a claimed order's batch with no recipe label to the Brewery's default recipe, and the batch still waits for the deadline when its Brewery issue was not read, the default cannot run or a recipe's `concurrency` holds it ([ADR 0449](../../adr/0449-foedrum-serve-routes-a-claimed-order-with-no-recipe-label-to-the-default-recipe.md)).
