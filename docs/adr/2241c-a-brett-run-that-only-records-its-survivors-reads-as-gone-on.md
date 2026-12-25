# 2241c. A Brett run that only records its survivors reads as gone on

Date: 2026-12-24 · Status: Accepted · Amends [2068](2068-a-blocking-brett-step-whose-send-backs-ran-out-files-a-follow-up-issue-and-the-batch-goes-on.md) (how the run that ends a step at the cap reads) and [0261](0261-the-status-path-says-why-a-failed-attempt-failed-and-what-answered-a-question.md) (that run shows no reason for a failure)

## Context

A blocking Brett step past its send-back only records its survivors, and the batch goes on.
Its run still showed as failed, `blocked (findings)`, which reads as another send-back.

## Decision

- **The attempt's `step.finished` is marked `survivorsNoted`** when it ended blocked by findings with a survivor, its findings route has no send-back left and not every finding is under `.claude/`.
  The engine decides it when it records the end, so no surface works it out again.
  The attempt's outcome stays blocked by findings.
- **A marked attempt reads `went on, noted <n> survivors`** on serve's line for its end, on the status comment's step line and on its path, the last two marked `⚠️` and not `❌`.
- **The run that sends the batch back reads as failed,** as before.

## Consequences

- The count is of the attempt's survivors, kept verdicts included, so it can be more than the leftovers issue lists.
- An attempt recorded without the mark still reads as failed.
- **By hand in an existing Brewery:** nothing.
