# 0552. The Gauger's success after a guard hand-over goes back along the refused round's route

Date: 2026-12-05 · Status: Accepted · Amends [0528](0528-a-gauger-round-that-only-updates-tests-is-proven-by-passing-whoever-sent-it-and-the-tests-guard-hands-over-to-the-gauger.md) (what follows the Gauger's round that the guard's hand-over sent, and how its round counts) · Amended by [1683](1683-the-retry-after-a-guard-hand-over-is-told-what-the-gauger-s-round-did.md)

## Context
[ADR 0528](0528-a-gauger-round-that-only-updates-tests-is-proven-by-passing-whoever-sent-it-and-the-tests-guard-hands-over-to-the-gauger.md) hands an attempt the tests guard refused over to the Gauger along a failed route from the refused step. When the Gauger's round succeeded, only a round a Taster's findings split handed the batch on (`handOnOf`); the batch otherwise went on in recipe order, so the Cellarman's next attempt got no route input. What had sent him back (a Taster's findings, a pull request's failed checks) was lost, and the batch ran the Finer, green and Brett before the Taster found the same findings again, one of its rounds and a full mutant run later.

## Decision
- **Back along the refused round's route.** When the Gauger's round that a guard hand-over sent succeeds, and the refused attempt belonged to a round with a route (its `why`, `from`, `cause` and route input), the batch goes back to the refused step at once, with no red proof between, as [ADR 0506](0506-a-fix-on-a-finding-about-a-test-the-gauger-committed-goes-to-the-gauger-first.md) does for a person's answer. The new attempt is a retry of the refused round, so it carries that round's route as a retry always does, and its route input is the one the refused round had.
- **One round.** The retry belongs to the refused round, which the route counts once, not twice: a route's rounds are the same after the Gauger's round as before it.
- **No route, no hand-back.** A refused attempt that had no route (a first attempt) goes on in recipe order, as before.
- **A fresh session.** An attempt scheduled again after one the tests guard refused starts a session of its own, never resuming the refused one: that session's worktree lacks the Gauger's commit, so resuming it would bring the refusal back.
- **Outside the step's attempts.** The hand-back does not ask whether the step has attempts left: the guard hands over once in each pass, so the hand-back happens once in each pass too, and a second refusal in the pass ends the batch as before.
- The hand-back reads the refused step's latest attempt, which must have ended with the guard's refusal; a failed route that something else sent to the Gauger goes on as before.

## Consequences
- A pass that a guard hand-over splits uses one round of the Taster's route, not two as [ADR 0528](0528-a-gauger-round-that-only-updates-tests-is-proven-by-passing-whoever-sent-it-and-the-tests-guard-hands-over-to-the-gauger.md) says for a Taster's findings split; a findings split by the Gauger's own findings still counts two.
- The retry counts as an attempt of the refused round, so it spends one of the step's attempts if it fails.
- What sent the Cellarman back is no longer lost across the hand-over, so a Taster does not find the same findings again after a full pass and a mutant run, and a pull request's failed checks reach the round that has to fix them.
- An existing Brewery changes nothing by hand: the rule is in the engine and no recipe, brewer or setting changes.

## Alternatives considered
- **Schedule the Cellarman afresh along a copy of the route.** It would count as a second round of the route, and a rule would have to leave it out.
