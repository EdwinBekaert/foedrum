# 1600i. An agent's object can wake a session with a message

Date: 2026-12-29 · Status: Accepted · Amends [1600g](1600g-an-agent-says-whether-it-can-serve-and-what-it-cannot-do.md) (claude no longer lists that a message cannot wake it) · Amends [1600h](1600h-nothing-outside-an-agent-s-object-names-its-flags-tools-or-texts.md) (the object's members gain `tell`)

## Context
A running session read a message only at its next turn. Claude Code gives each session an inbox that another program on the machine can write to ([cross-session messaging](https://code.claude.com/docs/en/cross-session-messaging.md)): it needs Claude Code 2.1.224, on Windows 2.1.234. A session started with `--bare` or `--restricted` has none; one started with `--safe-mode` has.

What an inbox takes reaches a model, and the text may come from a stranger's issue.

## Decision
The agent object (`AgentProgram`, `src/brewers/agent.ts`) has the optional `tell(sessionId, text)`, which answers delivered, or not delivered with the reason. An agent without it is listed by doctor as one that cannot be woken by a message. [Interactive steps](../design/recipes/interactive-steps.md) has claude's rules.

- claude's `tell` finds the session's record by its id, takes the address and the key from claude's config folder, writes an auth line, where there is a key, and a user message line to the inbox and closes. Windows needs the key; elsewhere it is sent when the session has a key file.
- The object marks the text as data from another session and not the engineer's words or consent, between tags with a fresh nonce, so no caller can leave the mark out. Claude Code's own frame says the same about consent but also asks the session to act on the message.
- Delivered means that the inbox took the whole message, not that claude read it.

Parts of this are not in Claude Code's documentation. They were seen on Windows in 2.1.355 and on Linux in 2.1.357:

- the records `sessions/<pid>.json` with `sessionId`, `messagingSocketPath` and `procStart`;
- the key files `sessions/<pid>.<hex>.key` with `peerToken`, and `procStartFt` on Windows or `procStart` on Linux;
- the message line `{"type":"user","message":{"role":"user","content":"…"}}`.

Anything missing or of another form delivers nothing and says why.

## Consequences
- A newer Claude Code may change the undocumented parts. `tell` then delivers nothing, and no test notices: the tests run no claude.
- Tried once on each of Windows and Linux, both with `claude -p`, stream-json input, `--safe-mode`, `--setting-sources ""` and `--permission-mode dontAsk`: the idle session started a turn, and the socket sent nothing back. Not tried: an interactive session, a busy one, macOS, WSL 2, Linux without the key, and a session with its own `CLAUDE_CONFIG_DIR`.
- The documentation says a session without user settings can refuse messages from 2.1.349 on macOS and Linux, and names `crossSessionInbound: "accept"` as the remedy. Foedrum does not set it.
- The mark does not stop claude from doing what the text asks: in both test sends it did the harmless thing asked inside the tags. What a woken session may do stays with its permissions and sandbox.
- Sessions on Windows and in WSL 2 cannot reach each other.
- Nothing calls `tell` yet: when #2229 comes, it will store and route the messages.
- An existing Brewery need do nothing: the only change it sees is that doctor no longer lists, for claude, that a message cannot wake it.

## Alternatives considered
- **Leave claude under cannot**: a message would wait for the session's next turn, which an idle session may never have.
- **Send the caller's text as it is**: claude's own frame asks the session to act on it.
- **Build the socket's path**: its folder differs per session, so it is read from the record.
