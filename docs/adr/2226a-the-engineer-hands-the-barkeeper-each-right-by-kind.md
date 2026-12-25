# 2226a. The engineer hands the Barkeeper each right by kind

Date: 2026-12-24 · Status: Accepted · Amends [0019](0019-interactive-sessions-and-one-command-layer.md) (a command of the Barkeeper is not authorised by being run on the machine), [0030](0030-only-commands-that-change-state-are-recorded.md) (a command of the Barkeeper refused for want of a right is recorded too), [0125](0125-the-foedrum-plugin-is-markdown-skills-that-run-the-terminal-with-via-plugin.md) (the Barkeeper passes no `--via`), [0459](0459-a-rewind-takes-a-short-or-full-commit-and-resolves-it-in-the-clone.md) (which commits the Barkeeper's rewind takes), [1680](1680-foedrum-serve-prints-a-lasting-line-for-each-command-a-person-types.md) (`command.refused` takes `by` and `via` and has no line of serve's) and [1873](1873-as-names-who-typed-a-command-for-the-user-and-by-records-it.md) (the Barkeeper passes no `--as`)

## Context

An assistant that runs `foedrum` for the engineer, the Barkeeper, would have every right the terminal has.
It reads issue and brewer text in what the reading commands print, and that text can steer it.
Some decisions must stay the engineer's: letting a refused push go, going on past a sanitize stop, choosing what the Brewery learns, going on with a changed issue, and vouching for outside facts.
Claude Code's permission rules are not a security boundary, so Foedrum has to hold the line itself.

## Decision

- `FOEDRUM_SURFACE=barkeeper` makes a command the Barkeeper's, with the surface `barkeeper`. Foedrum only reads the variable, and refuses any other non-empty value. The Barkeeper passes neither `--as` nor `--via`.
- One table (`src/engine/barkeeper.ts`) reads each command as reading, of a kind or refused. A command it does not name is refused.
- The engineer hands each kind over with `foedrum grant <kind>` and takes it back with `foedrum revoke <kind>`. Both write events of the whole Brewery, and the fold keeps the rights held.
- `decide` asks for the right after the command would have been accepted from anyone, inside the transaction that would record it. An answer takes its kind from the stop it answers.
- Some things are no kind and cannot be handed over: `push`, `sanitize`, `merge`, `rights`, `proposals`, `changed-issue` and `outside-facts`.
- A refusal for want of a right records `command.refused` with no typed word, once for each command, kind and batch until a right changes. `foedrum serve` prints no line for it, since it changes nothing; a grant and a revoke each get one.
- The Barkeeper's rewind takes only a commit an attempt of the batch started from, or one on the first-parent line from there to its tip; a proof's attempt does not count. A commit on the base's own first-parent line is not one of the line, since a brewer can rebase its branch onto a newer base or reset it there.

[The commands page](../design/humans/commands.md#the-barkeeper) lists each command and kind.

## Consequences

- A session of the Barkeeper with the variable unset is the terminal, with every right. Nothing detects it.
- Within a right it was handed, steered text can still choose what the Barkeeper does.
- A new command that changes state needs an entry in the table, or it is refused to the Barkeeper.
- The log shows what the Barkeeper asked for and was not handed, so the engineer can decide whether to hand it over.
- **Migration:** none. An existing Brewery changes nothing: with `FOEDRUM_SURFACE` unset, a command is decided as before, with no right needed.

## Alternatives considered

- **Claude Code permission rules on the Barkeeper's session:** they match command lines, not the stop an answer answers, and are not a boundary.
- **A right per command:** `answer` does a different thing at each stop, so the engineer could not hand over a recipe choice without findings.
- **One right for everything the Barkeeper may do:** the engineer could not start small.
- **Record every refusal:** a loop that asks again would grow the log without end.
