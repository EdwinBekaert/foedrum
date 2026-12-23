# 0845. A step can take only the house-yeast rules of every file

Date: 2026-12-20 · Status: Accepted · Amends [0169](0169-house-yeast-rules-reach-a-batch-s-brewers-by-scope-and-lens.md) (the setting has a third value, a recipe step can override it, an attempt with no recorded start reads the repository's rules, and a step with no repository gets rules) and [0437](0437-a-taster-can-report-a-house-yeast-rule-as-wrong-and-a-writer-s-rules-are-not-cut-for-a-budget.md) (a writing brewer's step set to `"everywhere"` has a cap) and [1797a](1797a-rebuild-makes-the-inputs-a-past-attempt-read-from-the-state-cut-at-its-start.md) (a prove attempt of a source that ran in a folder of checkouts gets the Brewery layer's rules of every file instead of being refused) · Amended by [0841b](0841b-only-the-hop-scout-reaches-the-web-and-it-is-given-the-outside-questions-alone.md) and [2194e](2194e-a-house-yeast-glob-of-two-stars-is-every-file.md)

## Context
A brewer reads no `CLAUDE.md` and no `.claude/rules`, so the only way a house-yeast rule reaches it is the `houseYeast` input, and only six shipped brewers asked for it.
The rules whose scope is every file are the norms every brewer should follow, and they are small: the planner, the router, the mappers and the other brewers got none of them.
Giving those brewers every matching rule would cost them far more than the norms do.

## Decision
- **`houseYeast` has three values**, in a brewer file and on a recipe's brewer step, the step's over the file's: `true` (the rules that match the change), `false`, and `"everywhere"`.
- **`"everywhere"` gives the active rules of every file**: no globs and no language, or globs that are only `**/*`; of every lens; both layers, a repository rule over a Brewery rule of its id. On a Taster's step it replaces the selection by lens.
- **Its cap is the recipe's `houseYeastTokens`**, 600 by default, priced as the reviewers' budget is. A rule that would pass it is cut and recorded as cut.
- **An attempt with no recorded start reads the repository's rules at its worktree's commit.**
- **A step with no repository of its own gets the Brewery layer's rules of every file**, for `true` as for `"everywhere"`.
- **A rebuild** of a step that reads rules is still refused outside a prove attempt, a step with `false` is rebuilt, and a prove attempt of a source that ran in a folder of checkouts gets the Brewery layer's rules of every file instead of being refused.
- **The shipped recipes set `"everywhere"`** on every step whose brewer got no rules, but the sanitizer's, the lab-tech's and the watchman's, which run in no shipped step.
- **The engine never forces it**, and the rules stay data: an untrusted input that no guard, permission, tool or check reads.

## Consequences
- Those brewers' prompts grow by at most the cap.
- A rule of every file that passes the cap shows as cut in the `learnings` input, from any step set to `"everywhere"`, not only a reviewer's.
- A rule scoped to `**/*` now also matches an attempt that changed nothing.
- A shipped step set to `"everywhere"` can no longer be rebuilt outside a prove attempt.
- An existing Brewery that uses the shipped recipes and brewer files needs to change nothing: its brewers' prompts grow by at most the cap. A Brewery that keeps its own copy of a shipped recipe or brewer file gets neither `"everywhere"` nor the new `{houseYeast}` line, and adds them by hand where it wants them.
- The order asked for measures of real Brewmaster, Innkeeper and Surveyor attempts before the shipped recipes switched on. None was made with this change, so what the rules cost against an attempt's input tokens is not measured.

## Alternatives considered
- **A separate culture file.** A second place for the same norms, with its own review and drift.
- **The engine forcing the rules on every step.** Whether a step gets them stays the Brewery's choice.
- **`true` on every brewer.** It gives a planner or a router every rule that matches, with no cap for a step without a lens.
