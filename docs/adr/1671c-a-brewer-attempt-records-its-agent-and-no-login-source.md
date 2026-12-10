# 1671c. A brewer attempt records its agent and no login source

Date: 2026-12-09 · Status: Accepted · Amends [1637](1637-claude-s-login-source-is-recorded-on-step-finished-and-shown-by-replay-and-doctor-and-a-mismatch-stops-nothing.md) (the init check no longer requires `apiKeySource` and the `claude` report no longer holds it), [1657](1657-claude-s-login-source-is-optional-and-replay-and-doctor-say-login-not-recorded.md) (the optional `apiKeySource` of the report goes) and [1671a](1671a-replay-and-doctor-do-not-show-claude-s-login.md) (recording the source stops, as its decision said it would)

## Context
ADR 1671a stopped showing claude's login and kept recording it until the agent's name is recorded in its place.
The agent is the one fact of how claude ran that Foedrum names: the `agent` of `foedrum.jsonc`, which `models.jsonc` defines.

## Decision
- **`SessionRef`, the session on a brewer attempt's `step.started`, has a required `agent`**: the name of the setup's agent, a path-safe id.
  A fresh attempt records it, and so does a resumed one: it records the agent of the setup that runs it, not the one of the attempt whose session it continues, since the agent is the switch of ADR 1597 and a restart changes it.
  A check step has no session, so it records none.
- **The init check does not require `apiKeySource`.**
  An init without it passes the start check; one with it still does, as claude's own extra field.
- **The runner and the driver no longer carry the login.**
  A `claude` report holds the version and the model only, and a report that still holds an `apiKeySource` is refused.

## Migration
Stored events written before this change stop parsing: a `step.started` session has no `agent`, and a `step.finished` report may hold `apiKeySource`.
Before the first publish no compatibility or migration code is kept (CLAUDE.md), so an existing Brewery's events are changed by hand once, with `foedrum serve` stopped, after this merges:
- a `step.finished` report whose `apiKeySource` is `apiKeyHelper` gets the agent `claude_api` on the session of its attempt, and the `apiKeySource` is removed;
- every other old brewer attempt (`none`, no `apiKeySource`, no claude report) gets the agent `claude_sub`.

The old attempts' agent need not be exact history: the maintainer decided this fill is enough.

## Consequences
- `SessionFacts` and `AttemptEnd.session` in the code carry no login source.
- `schemas/event.json` has `agent` in the session and no `apiKeySource` in the report.
- The `Driver` takes the agent from the setup (`agent` of `ServeSetup`), `claude_sub` when it is given none.

## Alternatives considered
- **Record the agent on `step.finished`.** A check step finishes too, so it could not be required there, and an abandoned attempt has no finish; the session is known at the start and exists wherever a brewer runs.
- **Take the agent of a resumed attempt from the attempt it continues.** It would name an agent the setup no longer runs on after the switch.
