# 2226b. The log keeps each decision of the Barkeeper, and what a person decided stands

Date: 2026-12-25 · Status: Accepted · Amends [0030](0030-only-commands-that-change-state-are-recorded.md) (an accepted command of the Barkeeper records its decision too), [1680](1680-foedrum-serve-prints-a-lasting-line-for-each-command-a-person-types.md) (a command of the Barkeeper gets a line of serve's for its decision too) and [2226a](2226a-the-engineer-hands-the-barkeeper-each-right-by-kind.md) (a right no longer lets the Barkeeper undo what a person decided, which also narrows the commits its rewind takes)

## Context

A right of a kind lets the Barkeeper answer, approve, retry, rewind or cancel.
The engineer cannot check what it did with that: the log shows its events, not why, nor what was recommended.
And a right lets it undo what a person decided before: rewind past an answer, cancel a batch a person continued, or retry what a person stopped.
Text of issues and brewers can steer it there.

## Decision

- Every accepted command of the Barkeeper appends `barkeeper.decided` in its transaction: the command, the order, what was asked and suggested, the answer and the reason.
- The Barkeeper gives that reason with `--reason`; without one the command is refused. A command of the Barkeeper with a secret-shaped word, the commit hashes of a rewind aside, is refused before it runs, since its words reach the log and the state branch.
- The event names no batch, so the state branch keeps it in the file of batchless events, and rack's archive does not forget it.
- `foedrum decisions` lists them, and `foedrum serve` prints a line for each, with its reason.
- The fold keeps what a person decided on each batch and order. One table (`src/engine/barkeeper.ts`) says which commands of the Barkeeper each decision refuses afterwards, and `decide` reads it before it accepts one. A decision the Barkeeper made, or Foedrum signed itself, refuses nothing.

[The commands page](../design/humans/commands.md#what-stands) shows the table.

## Consequences

- A person's commands are never refused for what stands, so a person can always undo a decision, their own or the Barkeeper's.
- A new event that names who decided needs a row in the table, and a new command or answer word of the Barkeeper a column.
- What stands errs towards refusing: the Barkeeper is refused where git cannot tell what a rewind keeps, or a label cannot be read.
- **Migration:** none. What stands is folded from the events an existing log holds, so it applies to decisions made before this change too.

## Alternatives considered

- **Take a right back after each decision of a person:** a right holds for the whole Brewery, and the engineer would have to remember.
- **A rule in the Barkeeper's prompt:** steered text can talk it out of a rule, and nothing checks it.
- **Keep the reason on each event of the command:** a command records several events, or one of many types, and each would need the fields.
