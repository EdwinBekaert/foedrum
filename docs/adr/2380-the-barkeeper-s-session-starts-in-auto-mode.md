# 2380. The Barkeeper's session starts in auto mode

Date: 2026-12-27 · Status: Accepted · Amends [1211a](1211a-foedrum-barkeeper-opens-a-session-that-runs-only-foedrum-s-commands.md) (the session `foedrum barkeeper` opens runs in permission mode `auto`, not `default`, and its hook refuses a command over 10,000 characters)

## Context

`foedrum barkeeper` started claude in permission mode `default`, and the design page said never `auto`.
The maintainer asked for auto mode, with the session's limits as they are.
In auto mode a classifier decides on the calls no rule or hook decides, in place of a prompt, so the question is whether any of the session's limits rested on such a prompt.

Claude Code's documentation, read on 27 December 2026 ([permission modes](https://code.claude.com/docs/en/permission-modes), [permissions](https://code.claude.com/docs/en/permissions)), says:

- **Rules:** allow, ask and deny rules resolve before the classifier, and no mode approves a tool that an ask rule matches.
- **Allow rules:** entering auto mode drops broad ones, such as `Bash(*)` or a wildcarded interpreter, and keeps narrow ones.
- **Hooks:** a PreToolUse hook that exits 2 stops the call before the rules are read.
- **Reads:** auto mode reads outside the working directories without asking, unless `blockReadsOutsideWorkingDirectories` is on, which refuses the file tools there in every mode. With it on, the classifier can review a shell command that reads such a path, where another mode asks.
- **Long commands:** a command over 10,000 characters cannot be parsed and always prompts, also where an allow rule matches. What auto mode does with one is not documented, so the classifier might decide where `default` asks.

The session has `blockReadsOutsideWorkingDirectories` on, and its hook refuses every shell command but a plain `foedrum` one, so no shell command that reads a file gets to the classifier.
That hook read no length, though: it let a `foedrum` or `foedrum once` command of 12,000 characters pass.

Seen with claude 2.1.355 on Windows, in a `claude -p` run with the session's own settings, tools and hook and a stub `foedrum`, once in `auto` and once in `default`, with the same outcome in both:

| Call | Outcome |
| --- | --- |
| `foedrum status` | ran |
| `foedrum once retry 7 --reason 'test'` | needed an approval, so `-p` denied it |
| `git status`, and `cat` of a file outside | refused by the hook |
| Read and Grep outside the working directories | refused by the block |
| WebFetch and WebSearch | needed an approval, so `-p` denied them |

## Decision

- `foedrum barkeeper` starts claude with `--permission-mode auto`.
- The hook refuses a command over 10,000 characters, with a line that says to shorten it, so none reaches the undocumented case.
- The rest of the hook, the allow rule on `foedrum`, the ask rules on `foedrum once` and the web tools, the deny rules, the block on outside reads and the tool list stay as they are.

## Consequences

- The session can do nothing without asking that it could not do before: what asked the engineer still asks, and what was refused is still refused.
- A command over 10,000 characters, which the engineer could approve before, is refused: a long reason or note has to be shorter.
- The limits now rest on those rules and the hook alone. A tool added to the session later, with no rule for it, goes to the classifier where `default` would ask the engineer, so it needs an ask rule of its own.
- Auto mode also nudges claude to work on without clarifying questions. The default brewer file tells the Barkeeper to wait for a yes before a command that changes something; for a kind the engineer already granted, that wait is a prompt's rule alone, as before.
- Where auto mode is not available, claude starts the session in its Manual mode, which is `default`.
- No test runs a real claude, so a later release that changes how auto mode treats rules or hooks is not noticed by one.
- **Migration:** none. A Brewery need change nothing.

## Alternatives considered

- **Leave long commands to claude:** whether `foedrum once` still asks would rest on what its documentation does not say.
- **Stay in `default`:** it asks for nothing the ask rules do not ask for already.
- **Name no mode:** the session would then follow claude's own default, which has changed between versions.
