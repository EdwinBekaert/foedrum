# Step outcome: the single contract

Every step ends in one outcome, defined in [`src/schemas/step-outcome.ts`](../../../src/schemas/step-outcome.ts):

| Kind | Carries |
|---|---|
| `succeeded` | the step's output |
| `failed` | whether it is retryable, the reason, and `overran: "turns"` when the agent stopped a brewer's run at its turn limit (claude's `--max-turns`) and its retry resumes the session ([ADR 0175](../../adr/0175-a-turn-overrun-is-retried-by-resuming-its-session-and-keeps-its-out-doc.md)), and `secrets: true` when the scan of a `done` attempt's commits found what the push would refuse, or a commit message line that credits Claude, so its retry is told why ([ADR 0187](../../adr/0187-a-committing-brewer-s-attempt-is-scanned-for-secrets-when-it-ends-done.md), [ADR 2089](../../adr/2089-a-commit-that-credits-claude-fails-the-attempt-and-the-readings-its-reviews-found-loose-are-tightened.md)), and `timedOut: true` when a check was killed at the step's deadline: it is retryable and never goes along `onFail` ([ADR 0511](../../adr/0511-a-check-killed-at-the-step-s-deadline-is-tried-again-and-never-sent-back-along-onfail.md)), and `unreachable: true` when the attempt could not start because GitHub could not be reached: it is tried again after a wait, spends no attempt and never goes along `onFail` ([ADR 2131](../../adr/2131-an-attempt-that-cannot-reach-github-at-its-start-waits-and-tries-again-and-spends-no-attempt.md)), and `lostSession: true` when the run found no session to resume: the engine knows a lost session by this mark, never by how the reason starts ([ADR 1600b](../../adr/1600b-a-step-whose-model-differs-from-the-one-asked-for-stops.md)) |
| `needs_input` | the questions |
| `cancelled` | nothing |

Every step kind (brewer, check, human gate, action, fan-out) ends in exactly one of these kinds.
An exhaustive `switch` makes an unhandled outcome a compile error ([ADR 0005](../../adr/0005-typed-step-outcomes-and-out-docs.md)).

How a brewer attempt reaches its outcome: [how a brewer runs](../recipes/how-a-brewer-runs.md).
A refused login key, a refused model, a run on another model than the one asked for and a run-out limit or balance are each `blocked` on the environment ([ADR 1600b](../../adr/1600b-a-step-whose-model-differs-from-the-one-asked-for-stops.md)).
Beside the outcome, `step.finished` records `refusedKey: true` for a refused key and `outOfTokens` for a run-out limit or balance, and neither on any other end.
With a backup to go on with, such an end does not make the batch Stuck ([the backup chain](usage-window.md#the-backup-chain)).
