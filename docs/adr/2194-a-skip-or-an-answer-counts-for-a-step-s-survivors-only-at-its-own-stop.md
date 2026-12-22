# 2194. A skip or an answer counts for a step's survivors only at its own stop

Date: 2026-12-22 · Status: Accepted · Amends [2068](2068-a-blocking-brett-step-whose-send-backs-ran-out-files-a-follow-up-issue-and-the-batch-goes-on.md) (a person moves the batch past a step's survivors only at that step's own stop) and [2132](2132-mutant-survivors-are-filed-at-the-merge-into-one-open-mutants-issue.md) (a skip or an answer at another step's stop takes no survivor from the note on the pull request or the mutants issue)

## Context

A skip, and an answer to a findings stop, mark every step that is left open then.
A blocking Brett step whose send-backs ran out stays blocked while the batch goes on, so a person's skip or answer at a later stop marked it too, and its survivors left the note on the pull request and the mutants issue without a word.

## Decision

- A skip or a findings answer takes a step's survivors out only when the stop it resolves was that step's.
- A stop is a step's when it names the step, or lists that step's findings, as a parallel group's stop lists those of every blocked child.

## Consequences

- Survivors a batch went on past are noted and filed, whatever a person later decides about another step's findings.
- `skips` and `answered`, which the pull request's body and a later skip read, mark the steps as before.
- A Brewery changes nothing by hand: which stop a person resolved is read from the events the store already holds.

## Alternatives considered

- **Mark only the stop's steps as skipped or answered:** would change which steps the pull request's body lists as left open.
