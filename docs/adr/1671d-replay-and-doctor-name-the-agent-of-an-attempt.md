# 1671d. Replay and doctor name the agent of an attempt

Date: 2026-12-10 · Status: Accepted · Amends [1671a](1671a-replay-and-doctor-do-not-show-claude-s-login.md) (replay's finished line and doctor's `Agent:` line gain the agent of the attempt, never its login)

## Context
ADR 1671c records the agent on the session of a brewer attempt's `step.started`.
The agent is the one fact of how claude ran that Foedrum names, so replay and doctor can show it where they once showed the login.

## Decision
- **`foedrum replay` ends the finished line of a brewer attempt with `, agent <name>`**, after its outcome's own text: `#1 finished: succeeded, agent claude_api`.
  A check step has no session, so its line has no agent part; a scheduled or started attempt's line is unchanged.
- **Doctor's `Agent:` line ends with `; last run: <name>`**, the agent of the last brewer attempt the event log holds that reported a model, after the line's closing parenthesis.
  It can differ from the agent `foedrum.jsonc` names right after a switch, and judges no fit: it is no problem and no verdict.
  The line has no such part when the event log holds no such attempt or doctor did not read it.
- Both read `session.agent` of the attempt's own `step.started`; neither reads claude's report.

## Consequences
- `ModelUsed` in `src/engine/tasting-suggestions.ts` has a required `agent`, read from the start with the same attempt key as its schedule and finish.
- `docs/design/recipes/configuration.md` describes the `Agent:` line with the last run's agent.
