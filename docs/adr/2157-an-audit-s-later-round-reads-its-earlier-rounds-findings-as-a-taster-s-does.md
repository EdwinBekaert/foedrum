# 2157. An audit's later round reads its earlier rounds' findings as a Taster's does

Date: 2026-12-22 · Status: Accepted · Amends [2124](2124-a-fix-round-holds-the-blocked-round-s-commits-and-may-ask-for-the-base.md) (the audit findings `step.finished` keeps are also the input of a later audit)

## Context
In Split-batch the prompt audit sends its findings back to the Scrivener once, and the Scrivener may dismiss one with a reason.
The Tallyman learned of a dismissal only from the `dispositions` in the out doc of the latest `write` attempt.
When another `write` round came in between, one that answered `measure` or the Taster, that out doc no longer held the dismissal, so the Tallyman could raise the finding again with the audit's one round used up, and the batch went Stuck on a finding already answered.
A Taster has no such gap, since a later round of its step gets `earlierFindings`, and ADR 2124 records an audit's findings in the same way.

## Decision
- A later attempt of a step whose brewer writes the `audit` out doc gets the input `earlierFindings`: the findings of the earlier rounds of that step, each with its disposition or as ignored by a person, made by the code that makes a Taster's and held to the same limits. The out doc schema decides, not the brewer's name, so a Brewery's own brewer gets it too.
- A round of an audit is an attempt that was blocked by findings. A first audit gets no input.
- The dispositions are those of the attempt the audit's findings route brought back, so a later `write` round that answered another step does not replace them.
- An audit gets its own step's rounds only: no findings another step's Taster held, and no remarks of a person's review.
- The engine's fixed text for the input speaks of earlier audits. It says of keeping a finding again what the lenses' fixed text says of raising one.
- The default Tallyman keeps no finding again that `earlierFindings` shows dismissed or pre-existing with a reason that holds, or ignored by a person, in place of its sentence about the `dispositions` of the latest `write` attempt.
- A rebuilt attempt plan reads the input from the same records, as a Taster's.

## Consequences
- A dismissal outlasts the `write` rounds between two audits.
- By hand in an existing Brewery: a Brewery that keeps its own `tallyman.md` takes the changed line from `defaults/brewers/tallyman.md`. It gets the input and the engine's text before it does, since both follow the out doc schema.
- Code: `earlierFindingsFor` in `src/brewers/attempt-changes.ts`, the gate in `src/brewers/attempt-input-list.ts`, and the audit's fixed text (`earlierFindingsText`) in `src/brewers/attempt-rounds.ts`.
- Design: [tasting](../design/recipes/tasting.md), [brewers](../design/recipes/brewers.md) and [the default recipes](../design/recipes/defaults.md).
