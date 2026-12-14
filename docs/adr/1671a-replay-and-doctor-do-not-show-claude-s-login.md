# 1671a. Replay and doctor do not show claude's login

Date: 2026-12-09 · Status: Accepted · Amends [1637](1637-claude-s-login-source-is-recorded-on-step-finished-and-shown-by-replay-and-doctor-and-a-mismatch-stops-nothing.md) (`foedrum replay` and doctor's `Agent:` line no longer show the login or judge a mismatch) and [1657](1657-claude-s-login-source-is-optional-and-replay-and-doctor-say-login-not-recorded.md) (the `login not recorded` parts of replay and doctor go) · Amended by [1671c](1671c-a-brewer-attempt-records-its-agent-and-no-login-source.md) and [1671d](1671d-replay-and-doctor-name-the-agent-of-an-attempt.md)

## Context
ADR 1637 made `foedrum replay` show the login source claude's init named after each finished attempt, and doctor's `Agent:` line show the last run's source with a `mismatch` verdict.
The login says how an engineer pays for claude (a subscription login, an API key, a key helper).
That is private to the engineer, and the text of replay and doctor is what engineers paste into issues and pull requests.

## Decision
- **Foedrum records and logs no account, email or key anywhere** (events, state branch, serve log, doctor), not even masked; the only fact about how claude runs that it names is the agent's name.
- **`foedrum replay` ends a finished attempt's line at its outcome**: `#1 finished: succeeded`.
  It has no login part and no `login not recorded`.
- **Doctor's `Agent:` line names the agent and nothing of the login.**
  It has no `; last run: login …`, no `login not recorded` and no `(mismatch: …)`.
- **The init check and the driver keep recording `apiKeySource` on `step.finished` for now.**
  Until the agent is recorded in its place, every new attempt keeps one fact of how it ran.
  Recording `apiKeySource` stops when the agent's name is recorded (a later sub-order of #255).
- Of ADR 1657, the display parts (`, login not recorded` on replay, `; last run: login not recorded` on doctor) go with this decision; its optional `apiKeySource` stays.

## Consequences
- `ModelUsed` in `src/engine/tasting-suggestions.ts` has no login, since doctor read it only for the removed text.
- A `claude_api` run that reports `/login managed key`, or a `claude_sub` run that reports `apiKeyHelper`, shows nowhere in replay or doctor.
- `docs/design/recipes/configuration.md` describes the `Agent:` line without the login.

## Alternatives considered
- **Also stop recording the source now.** Attempts run between this change and the one that records the agent would then carry neither the login nor the agent, and their only other fact, the attempt's settings file, is deleted when their batch ends.
