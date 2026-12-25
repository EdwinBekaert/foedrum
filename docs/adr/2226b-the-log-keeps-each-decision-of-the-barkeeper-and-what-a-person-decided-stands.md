# 2226b. The log keeps each decision of the Barkeeper, and what a person decided stands

Date: 2026-12-25 · Status: Accepted · Amends [0030](0030-only-commands-that-change-state-are-recorded.md) (an accepted command of the Barkeeper records its decision too, and one more read-only command), [0125](0125-the-foedrum-plugin-is-markdown-skills-that-run-the-terminal-with-via-plugin.md) (one more command the plugin carries), [1680](1680-foedrum-serve-prints-a-lasting-line-for-each-command-a-person-types.md) (a command of the Barkeeper gets a line of serve's for its decision too), [2005](2005-serve-s-command-lines-lead-as-step-lines-do-and-the-screen-groups-a-batch-s-lines.md) (that line, about one order, leads with its latest batch too) and [2226a](2226a-the-engineer-hands-the-barkeeper-each-right-by-kind.md) (a right no longer lets the Barkeeper undo what a person decided, which also narrows the commits its rewind takes)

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
- A person's rank or continue of an order stands until the order is over: each of its batches is cancelled or on tap with no pull request left to wait for and no approved plan whose breakdown is still to be recorded, and, unless the order was cancelled, no sub-order is left to start. Neither event names a batch, so `decide` records `order.ended`, which names none either, with the events that left the order over; rack's archive of the order's batches therefore does not make them stand again. A rank of an order with no batch yet stands from when it is recorded; a continue of an order that is over, which no later event would end, leaves nothing standing.

[The commands page](../design/humans/commands.md#what-stands) shows the table.

## Consequences

- A person's commands are never refused for what stands, so a person can always undo a decision, their own or the Barkeeper's.
- A new event that names who decided needs a row in the table, and a new command or answer word of the Barkeeper a column.
- What stands errs towards refusing: the Barkeeper is refused where git cannot tell what a rewind keeps, or a label cannot be read.
- **Migration:** none. No file of a Brewery changes, and a command of the Barkeeper without `--reason` is refused with a line that names it. What stands is folded from the events an existing log holds, so it applies to decisions made before this change too. No `order.ended` is written for an order that was over before it, so a rank of one whose batches rack had already archived still stands; a continue of one does not, since the fold finds no batch of it left to brew.

## Alternatives considered

- **Take a right back after each decision of a person:** a right holds for the whole Brewery, and the engineer would have to remember.
- **A rule in the Barkeeper's prompt:** steered text can talk it out of a rule, and nothing checks it.
- **Keep the reason on each event of the command:** a command records several events, or one of many types, and each would need the fields.
