# 1873. `--as <name>` names who typed a command for the user, and `by` records it

Date: 2026-12-15 · Status: Accepted · Amends [1680](1680-foedrum-serve-prints-a-lasting-line-for-each-command-a-person-types.md) (what `by` says on serve's lines) · Amended by [1908](1908-serve-s-live-lines-are-columns-and-its-command-lines-name-only-an-as.md) and [1947](1947-command-replies-and-status-name-only-the-agent-and-the-text-foedrum-outputs-names-no-adr.md)

## Context
A command records `by` as the operating system's user and `via` as the surface.
A command an agent types for the engineer on the same laptop therefore reads as the engineer's own: serve printed `rewound to green by edwin via terminal` for a rewind a session typed.

## Decision
- Every command but `serve` takes `--as <name>`, the name of who typed the command for the user, such as `--as foedrum-consultant`.
  The command records `by` as `<user> as <name>`, so each place that shows `by` shows it with no other change: `rewound to green by edwin as foedrum-consultant via terminal`.
- The name is one word of letters, digits, `-`, `_` and `.`, at most 40 characters.
  Anything else is refused with one line and exit code 2, as `--via` refuses a surface it does not know, and nothing is recorded.
- Without `--as`, `by` is the user alone, as before.
- `brew`, `mash`, `lauter` and `takeover` declare an `--as` of their own, which names the driver ([0123](0123-foedrum-brew-drives-one-batch-under-an-owner-of-its-own.md)).
  It keeps that meaning, and those four record `by` as the user alone: the two meanings are not mixed on one option.
- The name is recorded as typed and is not checked against any person or agent: it says who typed, never who may.
  A line that names the GitHub login ([0497](0497-public-text-names-the-github-login-of-who-answered-never-the-terminal-user-name.md)) still names it, never this `by`.

## Consequences
- An agent that types for an engineer says so on every line that shows `by`: `foedrum status`, `foedrum stuck`, serve's lasting lines and `foedrum replay`.
- A command typed through `brew`, `mash`, `lauter` or `takeover` cannot say who typed it; that waits for a name of the driver's `--as` that does not clash.
