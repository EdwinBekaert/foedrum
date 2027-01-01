# 2430a. A started session accepts messages, and status reads a project's recipe for its limit

Date: 2027-01-01 · Status: Accepted · Amends [1600i](1600i-an-agent-object-can-wake-a-session-with-a-message.md) (Foedrum sets `crossSessionInbound`) · Amends [2269f](2269f-each-repository-has-its-own-recipe-list-and-a-label-can-name-a-version.md) (`foedrum status` judges a project's limit line by the project's own file)

## Context
With `crossSessionInbound` unset, Claude Code decides for each message of another session whether to deliver or hold it, by the permission modes of both sessions, and a session without user settings can refuse it ([cross-session messaging](https://code.claude.com/docs/en/cross-session-messaging.md)). Every session Foedrum starts has no user settings, so `tell` could fail to wake it.

`foedrum status` read no repository's files, so the limit line of a project's recipe was judged by another file of that name, or left out.

## Decision
- The settings file of a headless, resumed, interactive and review session holds `crossSessionInbound: "accept"`. The settings schema takes no other value.
- `foedrum status` reads the own files of the first Brewing batch of each recipe version, from the clone and fetching nothing, before it prints the limit lines. Files that cannot be read get one line for each repository and commit, saying why, above the board.

## Consequences
- Text of any local program or session that reaches a session's inbox is delivered to that session's model, also where `claude` would have held it. It cannot approve a prompt or run a slash command, and the session's permissions and sandbox still apply.
- Only Foedrum's own `tell` marks a text as data from another session. Text another sender writes to the inbox carries no such mark, so only the session's permissions and sandbox hold it.
- Review sessions, which run a pull request's head, accept messages too.
- Nothing calls `tell` yet, so the open inbox has no use of Foedrum's own today.
- That the setting holds under `--safe-mode` and `--setting-sources ""` is inferred from the documentation; no test runs `claude`.
- The Barkeeper's session has its own settings file, which does not set it.

## Alternatives considered
- **Leave it unset until something calls `tell`**: a session woken then could hold or drop the message.
- **Have `status` read every Brewing batch's files**: the limit line is asked as the first batch of a version asks, so the others' files say nothing more.
