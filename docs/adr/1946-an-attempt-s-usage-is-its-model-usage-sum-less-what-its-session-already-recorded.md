# 1946. An attempt's usage is its model usage sum, less what its session already recorded

Date: 2026-12-18 · Status: Accepted · Amends [0042](0042-the-claude-command-line-and-stream-contract.md) (which tokens the runner records), [0172](0172-an-attempt-s-receipt-from-its-stream.md) (what `step.finished`'s `usage` covers) and [0181](0181-receipts-show-no-cost.md) (what a resumed attempt's tokens cover)

## Context
claude's final `result` carries two token counts. `usage` covers the main session only. `modelUsage` lists each model the run used and includes its subagents.
The runner recorded `usage`, so every sum of an attempt's tokens (the batch total, the status lines, the brewer report, "How this was brewed") left the subagents out.
Batch #383's second nip attempt recorded 24,166,276 tokens for the main session; its review subagent spent 3,500,110 more, which `modelUsage` held and nothing added.
On `--resume`, `modelUsage` covers the whole session (ADR 0172), so recording it as it comes would count the session's earlier runs a second time.

## Decision
- **An attempt's `usage` is the sum of `modelUsage` over all its models**, each of the four counts on its own. The result's `usage` is used only when the result has no readable `modelUsage`.
- **A resumed run records what it added**: its `modelUsage` sum less the usage the session's earlier runs recorded, each count held at zero because an event holds no negative count.
  The attempt plan carries that earlier usage: the usage of the same session's earlier finished attempts in the step, each once. A send-back resume inside an attempt takes the plan's amount plus its first run's own usage, and `afterSendBack` adds the two runs.
- `receipt.models` stays `modelUsage` per model as claude reported it.
- Every sum of `usage` is unchanged and now includes the subagents.

## Consequences
- A run like the nip attempt of batch #383 records its main session plus its review subagent.
- Each token is counted once across the attempts and send-back runs of one session.
- Where an earlier attempt recorded only a main session's `usage`, the resuming attempt records the subagents' tokens that attempt left out, so the total still counts them once.
- A batch already brewed keeps the totals it recorded.
- Existing Brewery: nothing to change; serve's next start runs it.

## Alternatives considered
- **Keep `usage` and add the subagents in each sum:** four sums would each read `receipt.models`, and a resumed run's models are the session's, which needs the same subtraction.
- **Record `modelUsage` as it comes on a resume:** counts the session's earlier part again in the batch total.
