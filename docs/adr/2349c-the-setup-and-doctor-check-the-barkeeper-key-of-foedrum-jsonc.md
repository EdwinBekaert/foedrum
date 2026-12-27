# 2349c. The setup and doctor check the `barkeeper` key of foedrum.jsonc

Date: 2026-12-26 · Status: Accepted · Amends [1211a](1211a-foedrum-barkeeper-opens-a-session-that-runs-only-foedrum-s-commands.md) (the key is checked where the Brewery's files are, not only when the session opens)

## Context

The `barkeeper` key of `foedrum.jsonc` names the agent, model level and effort of the Barkeeper's session ([1211a](1211a-foedrum-barkeeper-opens-a-session-that-runs-only-foedrum-s-commands.md)).
`foedrum serve`, `brew`, `resume` and `doctor` checked the Brewery's `agent` and each step's level and effort, and not this key, so an agent, level or effort that `models.jsonc` does not define showed only when someone ran `foedrum barkeeper`.

## Decision

- A Brewery that has the `barkeeper` key has it checked with its other files, by `serve`, `brew`, `resume` and `doctor`, with the same lines, beside the other problems.
- The check reads what the session would run as: the key's agent, else the Brewery's, its level, else `strong`, and its effort, else `moderate`.
  An agent `models.jsonc` does not define is one line, left out where it is the Brewery's agent, which already has a line of its own.
  A level or an effort that the agent does not translate is one line each.
- A Brewery without the key is not checked: one that never opens the session need not map `strong` and `moderate`.
- Nor is the key of a Brewery whose `turnedOff` names the brewer `barkeeper`, whose session never opens ([2349b](2349b-turning-off-the-brewer-barkeeper-stops-its-session.md)).

## Consequences

- A mistake in the key now stops the start of `serve`, `brew` and `resume`, and a running serve takes over no changed file until it is fixed, as with any mistake a start refuses.
- A Brewery without the key still learns of an agent that does not map the session's level or effort only from `foedrum barkeeper`.
- **Migration:** a Brewery whose `barkeeper` key, with its defaults, names what `models.jsonc` does not define now has to fix the key or `models.jsonc` before `serve`, `brew` or `resume` start; `foedrum doctor` names each.

## Alternatives considered

- **Check every Brewery, with the key or without:** a Brewery with an agent of its own that maps only what its recipes name would stop starting, over a session it may never open.
- **Only warn in doctor:** the Brewery's `agent` and each step's level and effort stop a start, and the same mistake in this key is no smaller.
