# 2330. A person's command on an issue records who gave it and from where, and serve says it

Date: 2026-12-26 · Status: Accepted · Amends [2228](2228-the-barkeeper-groups-files-labels-and-closes-issues-and-sends-a-pull-request-back.md) (the ledger's entry of a `group`, `file`, `label` or `close` names who gave it and from where) and [2005](2005-serve-s-command-lines-lead-as-step-lines-do-and-the-screen-groups-a-batch-s-lines.md) (the line of a command on an issue leads with the latest batch of that issue too)

## Context

ADR 2228 keeps what `group`, `file`, `label` and `close` did in the ledger alone, so a person's command left no record of who gave it or from where, which ADR 0030 asks of a command that changes state.
Serve finds its command lines from the events that say who, so it printed none for them.

## Decision

- The ledger's entry, `effect.applied`, takes `by` and `via`. A `group`, `file`, `label` or `close` records both, a person's and the Barkeeper's. An effect the engine applies by itself has no giver and records neither, so both are optional in the schema.
- `foedrum serve` prints a line for a person's entry, as [ADR 1680](1680-foedrum-serve-prints-a-lasting-line-for-each-command-a-person-types.md) has it for each command a person types: `takes over #3, #5`, `filed`, `labelled` or `closed`. It is about the ticket a `group` or `file` opened, or the issue labelled or closed, and leads with that issue's latest batch, or with the issue where it has none.
- The Barkeeper's entry gets no line of its own: the line of its `barkeeper.decided` says the command.
- In the table of what stands, a command on an issue is a row that refuses the Barkeeper nothing.

## Consequences

- The entry names who gave the run that wrote it. A command that stopped halfway and is run again records the giver of the later run, and a run that finds it done records nothing and prints no line.
- The line of a `label` names no label, since its entry keeps only the issue.
- Serve reads an `effect.applied` with a `by` as a command on an issue, so an effect of another kind that records a giver needs serve to tell them apart.
- A person's `send-back` still prints no line.
- **Migration:** none before the first publish, and an existing Brewery changes nothing by hand. An entry already in a log has neither field and folds as before. An older Foedrum cannot read an entry that has them, since the event schema takes no unknown field.

## Alternatives considered

- **A new event for who gave the command, beside the entry:** two events would say one thing.
- **Name the Brewery as the giver of the engine's own effects, to require both fields:** they would name a giver where nobody typed anything.
