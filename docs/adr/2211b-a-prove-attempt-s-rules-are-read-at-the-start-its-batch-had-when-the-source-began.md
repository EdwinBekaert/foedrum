# 2211b. A prove attempt's rules are read at the start its batch had when the source began

Date: 2026-12-23 · Status: Accepted · Amends [1192g](1192g-a-proposed-rule-reaches-a-proof-attempt-s-prompt-before-a-person-accepts-it.md) (the source's rules are read at its batch's change start as it was when the source began, not as the batch has it when the proof is planned)

## Context

A prove attempt makes its source's inputs again from the batch as it stood when the source began (ADR 1797a), but chose its source's rules at the start the batch had at the time of the proof.
That start can move: the first attempt that started in a repository sets it, and the first that succeeded replaces it.
With no map step, when a first test-writing attempt failed, the base moved and a later attempt succeeded, a proof of the first could choose rules the first never had.

## Decision

- A prove attempt reads its source's rules, and the files their scopes are matched against, from the change start the batch had when the source began, taken from the same view of the batch as the source's other inputs.
- For a resumed source that is when the first attempt of its session began, the one a rebuild is made from.

## Consequences

- **By hand in an existing Brewery:** nothing.
- A change the batch's start takes after the source began no longer changes which rules the proof is given.

## Alternatives considered

- **Read at the commit of the source's worktree:** a later step's source read its rules at the batch's start, while its worktree holds the batch's own commits, so the proof would take rules those commits added.
