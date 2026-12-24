# 2249. Split-batch and the Scrivener take no work under `.claude/`

Date: 2026-12-24 · Status: Accepted · Amends [1770](1770-an-order-of-text-a-model-reads-is-brewed-by-split-batch-which-measures-the-old-and-the-new-text.md) (a skill or rule under `.claude/` is no longer an order for the recipe)

## Context

Split-batch was offered for any text a model reads, a skill or rule under `.claude/` among them ([ADR 1770](1770-an-order-of-text-a-model-reads-is-brewed-by-split-batch-which-measures-the-old-and-the-new-text.md)).
Claude Code refuses a brewer's edit there, so such a change is a person's ([ADR 1266](1266-a-change-under-claude-is-a-person-s-never-a-brewer-s.md)).
The recipe's guidance still sent these orders to the Scrivener, whose first step could only fail.

## Decision

- The guidance of split-batch names no text under `.claude/`, and says an order for it is not this recipe.
- The Scrivener leaves a file under `.claude/` alone and names it in its out doc, and ends blocked as `unchanged` when the order asks for nothing else.
- The path check of `measure` still takes such a file as text, since nothing reaches it.

## Consequences

- An order that mixes text under `.claude/` with other text brews the other text and names the rest for a person.
- **By hand in an existing Brewery:** nothing, unless it keeps its own `split-batch.jsonc` or `scrivener.md`: that copy keeps the old text until it takes the new over.

## Alternatives considered

- **Refuse the order in the engine:** the recipe is chosen from its guidance, so the guidance is the place to say it.
