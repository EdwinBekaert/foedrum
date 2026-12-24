# 1981d. The pilot-batch recipe researches an approved scope read-only

Date: 2026-12-22 · Status: Accepted · Amends [0023](0023-language-independent-recipes.md) (a pilot's brewer is given none of a repository's toolchain rules), [0059](0059-attempt-plans-from-the-brewer-of-the-step.md) (the same, in an attempt's permissions), [0395](0395-the-maltster-maps-the-code-an-order-touches-before-the-gauger-on-the-explorer-alias.md) (not every read-only brewer is given the repository's commands) and [0457](0457-the-limits-are-one-backstop-claude-s-max-turns-a-hung-process-and-a-wall-clock.md) (the Pilot's two brewers stall at 60 minutes, not the 30 of every other default brewer, and have a wall clock of 240 minutes, not the 60 of the brewers that write) · Amended by [0841b](0841b-only-the-hop-scout-reaches-the-web-and-it-is-given-the-outside-questions-alone.md) and [1982](1982-a-pilot-s-panel-decides-with-a-person-what-follows-each-finding.md) · Extended by [2194b](2194b-a-pilot-finding-names-a-point-of-the-approved-scope.md)

## Context

A spike or research order (#1981) asks a question whose answer is findings, not a change.
The engine already waits for a person to approve a pilot's scope (ADR 1981a) and writes a pilot's findings to the Brewery (ADR 1981b), but no default recipe used either.
An order's text, and the code it names, reach the brewers that read them and the subagents those start.
An attempt adds its repository's `tools` rules to its brewer's allow list, a read-only brewer's too, so that text could have had a brewer run the repository's commands, some of which rewrite files or run code.

## Decision

Foedrum ships the recipe `pilot-batch`, of type `brew`, with three steps: `formulate`, `trial` and `log`.
`formulate` runs the brewer `pilot-formulate` (out doc schema `pilotScope`), which reads the order and the code and lists numbered points; the batch then waits Stuck as `plan_review`, and approve goes on to `trial`, never on tap.
`trial` runs the brewer `pilot-trial` (out doc schema `pilotFindings`), which reads the approved scope as `step:formulate` and answers with a finding for each point it tried.
`log` is the engine's `writeFindings` action.
The batch ends on tap with no pull request.

Both brewers run on the `strong` level at `moderate` effort, with a wall clock of 240 minutes, 600 turns at most and a stall of 60 minutes: a trial reads for hours in one session.
Each has access `read`, commits nothing, and allows exactly `Read`, `Grep`, `Glob`, `Task` and `Edit` of its own out doc; `WebFetch` and `WebSearch` are denied.

An attempt of a brewer whose out doc schema is `pilotScope` or `pilotFindings`, a Brewery's own included, is given none of its repository's `tools` rules (`attemptPermissions`, `src/brewers/attempt-session.ts`).
The order's text reaches such a brewer and the subagents it starts with `Task`, so its own allow list decides what the text can make them run, fetch or write; each prompt also names the order, the scope and every file as data.

The recipe carries guidance, so the Innkeeper offers it for a spike or research and names `pint`, `nip` and `deep-brew` for an order that builds a change.
A plan's sub-orders are never offered a recipe with a scope step (ADR 1981a).

## Consequences

A spike costs more time and tokens than a change of the same size, and its wall clock is four times a writer's.
A trial that needs a command run, a web page or a file written is out of this recipe's reach: its finding says what is left open.
With no shell, a pilot's attempt runs no repository `setup` either.
A Brewery already in use need do nothing: its Innkeeper offers `pilot-batch`, and no file of its own changes.
A Brewery's own pilot brewer that needs a command names it in its `tools.allow`.
