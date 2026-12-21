# 1981d. The pilot-batch recipe researches an approved scope read-only

Status: accepted.

Amends [0457](0457-the-limits-are-one-backstop-claude-s-max-turns-a-hung-process-and-a-wall-clock.md): the Pilot's two brewers stall at 60 minutes, not the 30 of every other default brewer, and have a wall clock of 240 minutes, not the 60 of the brewers that write.

## Context

A spike or research order (#1981) asks a question whose answer is findings, not a change.
The engine already waits for a person to approve a pilot's scope (ADR 1981a) and writes a pilot's findings to the Brewery (ADR 1981b), but no default recipe used either.
An order's text, and the code it names, reach the brewers that read them and the subagents those start.

## Decision

Foedrum ships the recipe `pilot-batch`, of type `brew`, with three steps: `formulate`, `trial` and `log`.
`formulate` runs the brewer `pilot-formulate` (out doc schema `pilotScope`), which reads the order and the code and lists numbered points; the batch then waits Stuck as `plan_review`, and approve goes on to `trial`, never on tap.
`trial` runs the brewer `pilot-trial` (out doc schema `pilotFindings`), which reads the approved scope as `step:formulate` and answers with a finding for each point it tried.
`log` is the engine's `writeFindings` action.
The batch ends on tap with no pull request.

Both brewers run on the `strong` level at `moderate` effort, with a wall clock of 240 minutes, 600 turns at most and a stall of 60 minutes: a trial reads for hours in one session.
Each has access `read`, commits nothing, and allows exactly `Read`, `Grep`, `Glob`, `Task` and `Edit` of its own out doc; `WebFetch` and `WebSearch` are denied.
The order's text reaches a brewer and the subagents it starts with `Task`, so that allow list, with no `Bash`, no web and no edit of any other file, decides what the text can make them run, fetch or write; each prompt also names the order, the scope and every file as data.

The recipe carries guidance, so the Innkeeper offers it for a spike or research and names `pint`, `nip` and `deep-brew` for an order that builds a change.
A plan's sub-orders are never offered a recipe with a scope step (ADR 1981a).

## Consequences

A spike costs more time and tokens than a change of the same size, and its wall clock is four times a writer's.
The 60-minute stall belongs to the Pilot's brewers alone; every other default brewer stalls at 30.
A trial that needs a command run, a web page or a file written is out of this recipe's reach: its finding says what is left open.
