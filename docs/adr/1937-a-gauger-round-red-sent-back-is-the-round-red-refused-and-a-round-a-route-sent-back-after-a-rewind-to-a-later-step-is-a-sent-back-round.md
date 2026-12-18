# 1937. A Gauger round red sent back is the round red refused, and a round a route sent back after a rewind to a later step is a sent-back round

Date: 2026-12-18 · Status: Accepted · Amends [0528](0528-a-gauger-round-that-only-updates-tests-is-proven-by-passing-whoever-sent-it-and-the-tests-guard-hands-over-to-the-gauger.md) (the red proof's own failed route no longer sends a round proven red when it follows a sent-back round), [1798b](1798b-a-gauger-round-that-starts-on-code-and-changes-only-tests-or-nothing-is-proven-by-passing.md) (a round red sent back starts on code when a round of its chain did), [1798f](1798f-a-findings-routed-gauger-round-on-code-may-correct-a-line-the-first-round-added.md) (a round red sent back after a Cellarman-sent round may correct a line the first round added too) and [1639](1639-a-gauger-round-a-rewind-with-a-note-scheduled-is-proven-by-passing-when-it-only-updates-tests.md) (the first round of a run after a rewind to a later step may be a sent-back round) and [1897](1897-a-gauger-round-a-mutant-step-sent-back-that-adds-a-test-is-proven-by-a-test-killing-a-survivor.md) (that holds after a rewind to a later step)

## Context
The red proof judges a Gauger round as a sent-back round only when `sentBackRound` names it. Two cases were refused as an opening round, "no test fails, so none shows the behaviour missing":

- Batch #352 (the rename of Nip to Pint, 15 December): the Cellarman sent one older test back to the Gauger, the round updated it on code that already held the rename, and red refused it, since no test can fail there. Red's failed route sent the batch back to the Gauger, whose next round had nothing more to change, and red refused it the same way, twice. Only `skip` and rewinds got the batch on.
- Batch #386 (18 December): after a rewind to green, the mutant step left a survivor and sent the batch back to the Gauger. The round was the first success of the run after the rewind, so it was taken for a round a rewind scheduled, and since the rewind scheduled green it was named no sent-back round: its kill was never checked.

## Decision
- **A round red sent back is the round red refused.** A Gauger round the failed route of the red step scheduled has the sender and the first round of the round before it that red refused, the latest Gauger success before it, and so on back over rounds red sent. It is a sent-back round when that sender is a findings route or the Cellarman's failed route, and is proven as that round is: by passing when it started on code and changed only test files the base or the batch holds, and by a kill when a mutant step's survivors sent the round it follows. Red commits nothing, so the round starts where the round red refused ended: it started on code when any round of the chain does, since the code that round started on lies under it, and a round that commits nothing is then proven by passing. Its survivors are those of the round at the end of the chain. The failed route of any other step, such as a mutant step's, and a round no route scheduled stay unfollowed, so they stay proven red.
- **A round a route sent back after a rewind to a later step is a sent-back round.** When a findings route or the Cellarman's failed route scheduled the first success of the current run and the rewind did not schedule the Gauger, its first round is the latest success of the run before, with that round's red tests. The kill check then runs for it.
- **Unchanged:** a first round that fails no test is refused. A round a rewind to the Gauger scheduled keeps its proof, with or without a note. A round no route scheduled is proven red.

## Consequences
- A round the red proof refused on code a Cellarman round brought needs no skip or rewind to green.
- After a rewind to green, a round a mutant step sent back is proven by its kill, as it is without the rewind.
- The older rule that red's own failed route sent a round proven red holds only for a round with no sent round to follow.
- **Brewery migration:** none: the engine restarted with a pull reads the new rule.

## Alternatives considered
- **Name red's failed route as a sender of its own:** a sent-back round needs a sender the red proof can judge, and the round red refused already has one.
- **Mark the round when the red step fails:** the route already holds the red step's name, so the batch needs no new event or field.
