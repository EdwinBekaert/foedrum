# 1683. The retry after a guard hand-over is told what the Gauger's round did

Date: 2026-12-09 · Status: Accepted · Amends [0552](0552-the-gauger-s-success-after-a-guard-hand-over-goes-back-along-the-refused-round-s-route.md) (the input of the retry that follows the Gauger's round of a guard hand-over), [0248](0248-a-retry-is-told-why-the-attempt-before-it-failed.md) (the words of that retry's retry input), [1469](1469-a-cellarman-round-after-the-gauger-needs-a-round-of-his-that-succeeded-and-a-repeated-check-failure-is-named-in-his-input.md) (the rounds whose `done` with no commit succeeds) · Amended by [2131](2131-an-attempt-that-cannot-reach-github-at-its-start-waits-and-tries-again-and-spends-no-attempt.md)

## Context
The retry that [ADR 0552](0552-the-gauger-s-success-after-a-guard-hand-over-goes-back-along-the-refused-round-s-route.md) schedules after the Gauger's round is told, as every retry is ([ADR 0248](0248-a-retry-is-told-why-the-attempt-before-it-failed.md)), that the attempt before it failed with the guard's reason: the lines of the Gauger's tests it changed or removed. It was not told that the Gauger's round has since changed those lines on purpose, so it read the reason as lines to restore, put the old ones back, and the guard refused it again as a change to the Gauger's new tests. A merge's own resolution of a Gauger line fails the guard by design ([ADR 0501](0501-a-line-main-changed-through-a-base-merge-is-not-the-attempt-s-to-keep.md)); the loop came from the retry's input.

## Decision
- **An input of its own.** The retry after a guard hand-over whose Gauger round succeeded on a commit gets an input that names the Gauger's round (its step and attempt), its commit and the summary of its out doc, and says that the lines the refusal named are now the Gauger's and the retry keeps them as they are at its start. The round is the latest one that a failed route from the refused step sent, that began after the refused attempt ended, and that succeeded on a commit; the engine reads it from the batch's attempts, since the retry's schedule names no Gauger round. A round that began before the refused attempt ended is an earlier pass's, so the retry of a hand-back retry that the guard refused again, which a pass does not hand over twice, is told nothing of it. The input goes after the route's input and before the retry input, and is held to the retry input's 64 KiB.
- **The refusal's reason stays, as the hand-over's.** The retry input of such a retry keeps the refused attempt's reason, with the words that the attempt was handed over to the Gauger and that the reason is not a list of lines to restore, in place of `failed:`. Its name, source and bound are the retry input's.
- **A summary that looks like a secret is left out**, as a reason is.
- **No other retry changes.** A retry after any other failure, and a retry of a refused attempt with no such Gauger round, gets the retry input of ADR 0248 as before.
- **The retry may end done with no commit.** The Gauger's round committed the lines the retry keeps, so a retry that this input is given to, of whichever brewer, has nothing left to change: its `done` with no commit succeeds, as a Cellarman's right after a Gauger round that committed does ([ADR 1469](1469-a-cellarman-round-after-the-gauger-needs-a-round-of-his-that-succeeded-and-a-repeated-check-failure-is-named-in-his-input.md)); without it the Blender's retry on the #254 shape would stop as a divergence. A Gauger round that ended on the commit it started at made no commit and is no such round.
- **The Blender's persona gains a line, its version rises to 2.** The Blender's rules let it change a call the base changed under the batch's own code and say a merge is in progress; on a hand-back retry neither holds. The line says the merge is concluded, the Gauger's lines stay, and nothing left to change is a valid end. The Cellarman's persona already keeps a Gauger's committed test, so it is unchanged.

## Consequences
- After a guard hand-over, the refused step's retry starts from the Gauger's lines and no longer loops on the guard.
- The prompt of a hand-back retry has one input more, held to 64 KiB.

## Existing Brewery
A Brewery that copied `brewers/blender.md` from Foedrum's defaults updates its copy by hand to version 2 to get the new line; its retry then keeps the Gauger's lines. A Brewery that did not copy it gets the persona with Foedrum. No recipe or setting changes.

## Alternatives considered
- **Only reword the retry input.** The retry would still not know the Gauger's commit or what it did.
- **A field on the schedule event naming the Gauger's round.** It would change an event the log already holds, for what the attempts already say.
