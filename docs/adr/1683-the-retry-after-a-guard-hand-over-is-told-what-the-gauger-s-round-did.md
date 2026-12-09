# 1683. The retry after a guard hand-over is told what the Gauger's round did

Date: 2026-12-09 · Status: Accepted · Amends [0552](0552-the-gauger-s-success-after-a-guard-hand-over-goes-back-along-the-refused-round-s-route.md) (the input of the retry that follows the Gauger's round of a guard hand-over), [0248](0248-a-retry-is-told-why-the-attempt-before-it-failed.md) (the words of that retry's retry input)

## Context
The retry that [ADR 0552](0552-the-gauger-s-success-after-a-guard-hand-over-goes-back-along-the-refused-round-s-route.md) schedules after the Gauger's round is told, as every retry is ([ADR 0248](0248-a-retry-is-told-why-the-attempt-before-it-failed.md)), that the attempt before it failed with the guard's reason: the lines of the Gauger's tests it changed or removed. It was not told that the Gauger's round has since changed those lines on purpose, so it read the reason as lines to restore, put the old ones back, and the guard refused it again as a change to the Gauger's new tests. A merge's own resolution of a Gauger line fails the guard by design ([ADR 0501](0501-a-line-main-changed-through-a-base-merge-is-not-the-attempt-s-to-keep.md)); the loop came from the retry's input.

## Decision
- **An input of its own.** The retry after a guard hand-over whose Gauger round succeeded on a commit gets an input that names the Gauger's round (its step and attempt), its commit and the summary of its out doc, and says that the lines the refusal named are now the Gauger's and the retry keeps them as they are at its start. The round is the latest one that a failed route from the refused step sent, that began after the refused attempt ended, and that succeeded on a commit; the engine reads it from the batch's attempts, since the retry's schedule names no Gauger round. A round that began before the refused attempt ended is an earlier pass's, so the retry of a hand-back retry that the guard refused again, which a pass does not hand over twice, is told nothing of it. The input goes after the route's input and before the retry input, and is held to the retry input's 64 KiB.
- **The refusal's reason stays, as the hand-over's.** The retry input of such a retry keeps the refused attempt's reason, with the words that the attempt was handed over to the Gauger and that the reason is not a list of lines to restore, in place of `failed:`. Its name, source and bound are the retry input's.
- **A summary that looks like a secret is left out**, as a reason is.
- **No other retry changes.** A retry after any other failure, and a retry of a refused attempt with no such Gauger round, gets the retry input of ADR 0248 as before.
- **No persona changes.** The input says what to keep; the Cellarman's and the Blender's rules to keep the Gauger's lines already stand, so neither persona's version rises.

## Consequences
- After a guard hand-over, the refused step's retry starts from the Gauger's lines and no longer loops on the guard.
- The prompt of a hand-back retry has one input more, held to 64 KiB.
- An existing Brewery changes nothing by hand: the rule is in the engine and no recipe, brewer or setting changes.

## Alternatives considered
- **Only reword the retry input.** The retry would still not know the Gauger's commit or what it did.
- **A field on the schedule event naming the Gauger's round.** It would change an event the log already holds, for what the attempts already say.
