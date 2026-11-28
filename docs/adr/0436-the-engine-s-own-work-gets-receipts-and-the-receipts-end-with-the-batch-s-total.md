# 0436. The engine's own work gets receipts, and the receipts end with the batch's total

Date: 2026-11-28 · Status: Accepted · Amends [0172](0172-an-attempt-s-receipt-from-its-stream.md) (a receipt is no longer only a model session's: the engine's own work in a step gets one too, and the batch's total is wall time from the order, split, and tokens by kind) and [0181](0181-receipts-show-no-cost.md) (the batch's total in `foedrum status` reads `batch total:` and its new parts)

## Context
ADR 0172 gives an attempt a receipt only when its claude stream was read. The engine's own work in a step had no time anywhere. A check step's readings carry none, Brett's mutant records carry none, and neither `step.started` nor `step.finished` says when it happened.

So on Brewery issues #26, #27 and #28 (2026-11-19), `mutants #1 · 19s · 4 turns · 110k tokens` stood for a step of about 15 minutes. #1161's receipts added up to 18m 57s for a batch that ran about 61 minutes. The rest was red, green, setup and mutant runs, which no line showed (#1180).

The total had a second problem. The status comment's Receipts list had no total at all. `foedrum status` put the sum last in its detail cell, after the current step, where it read as that step's.

## Decision
- **`step.started` and `step.finished` carry `at`**: the time the engine started the attempt, by the driver's clock, and the time it decided the attempt ended, by the clock decide was given. Both are required. The fold keeps them on the attempt as `startedAt` and `finishedAt`. They are the only times an attempt has, and the wall time and "an attempt runs now" are read from them.
- **Each gravity reading of a run carries `durationMs`**: how long the command took, from the clock before and after its run (`runLine`). That covers a check step's checks, the repository's setup before a brewer or a check step, the red proof's test run, a lockfile refresh, a brewer's checks before its end and the base check's reading. A `skipped` reading has none, since nothing ran.
- **Each mutant record carries `durationMs`**: how long its test run took, from its start to its end, up to its own deadline when it times out. A mutant that never ran (invalid, not judged, or reached by no test file) records 0. Brett's baseline run has no record to hold its time, and it is not counted yet.
- **The Receipts list shows the engine's work beside the model session**, in the order the attempts ran. Each line appears only when the attempt did that work:
  - `` `implement #1 setup` · 45s ``: the sum of its setup readings, before the session's line;
  - `` `implement #1` · 2m 38s · 31 turns · 1.34M tokens ``: the session, as ADR 0172 has it;
  - `` `green #1 checks` · 4m 3s ``: the sum of its other readings that ran;
  - `` `brett #1 mutants` · 3 mutants · 2m 0s ``: the mutants and the sum of their runs, after the session's line.
  The 30 lines and the count of the rest stand (ADR 0172), counted over these lines.
- **The list ends with the batch's total**, which grows as receipts come in: `` - **Total** · 3 attempts · 20m 0s wall (brewers 3m 38s, engine 7m 33s) · 35 turns · 1.54M tokens (output 78k, cache read 1.26M, cache write 200k, fresh input 2k) · 2 denied ``.
  - The attempts are those with a line.
  - The wall time runs from the order's `at` to the last `startedAt` or `finishedAt` of its attempts. So the status comment changes only when an event comes in, never from the clock alone, and needs no extra revision (ADR 0072). Where a time is given and an attempt runs, as in `foedrum status`, it runs to that time. A batch whose order has no time shows no wall time.
  - The brewers' share is the sum of the sessions' durations. The engine's share is the sum of the setup, check and mutant times above. What the wall time holds besides the two is waiting: for a slot, for CI, for a person, between ticks. It is not shown. Every number in the total is a sum of the lines above it, so it can be checked against them. Each attempt's `finishedAt − startedAt` would count more of the engine's work, such as worktrees, the baseline and pushes, but then the lines would no longer add up to it.
  - The tokens are `usage`'s four kinds summed over the attempts, then each kind by name. A part with nothing to show is left out, as before.
- **`foedrum status` labels the sum as the batch's**: `…; batch total: 3 attempts / 20m 0s wall (brewers 3m 38s, engine 7m 33s) / …`, still in ASCII, counted to the time it is given. The watch board's column keeps the total short, without the splits: `1 attempt / 5m 0s wall / 7 turns / 4.13k tokens`.

## Consequences
- The event format changes at once, with no optional field kept for older events (before the first publish, M7). The store parses every event it holds when it opens, and an event without `at` or `durationMs` no longer reads.
  **By hand in an existing Brewery:** before it upgrades, let its live batches end, or cancel them. The event log it wrote before this version cannot be read by this one: the store (`.foedrum/index.db`) and the state branch it is rebuilt from both hold events without these fields. So the Brewery migrates its log by hand at the upgrade. `foedrum doctor` cannot name this, since it would have to read the log that no longer reads.
- The tests write `at` and `durationMs` into their literal events and readings. One mechanical commit adds them to the older tests; #1249 will move those tests onto shared builders.
- Brett's baseline run, worktree creation and pushes stay outside the engine's share until a record holds their time.
