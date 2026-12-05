# 1468. A slot no running process holds is freed, and a batch sent to its fix step keeps its slot until its run stopped

Date: 2026-12-05 · Status: Accepted · Amends [1448](1448-only-the-merged-tree-run-frees-its-check-slot-and-a-run-whose-pull-request-is-no-longer-due-stops.md) (when a conflict or a moved branch frees a slot, and which batches count a slot)

## Context
[ADR 1448](1448-only-the-merged-tree-run-frees-its-check-slot-and-a-run-whose-pull-request-is-no-longer-due-stops.md) frees a slot "once it stopped, and not before". A full read of it found two gaps:

1. A conflict with a recipe that has a fix route aborts the run, and the tick sends the batch to its fix step in the same pass. The batch is no longer on tap, so the count dropped its slot while the old run's processes were still being killed, and `release` wrote nothing, since the log refused a record of a batch off tap. The cap ran one over, which ADR 1448's decision 12 accepted only for a merge, a close or a cancel.
2. A serve killed while a run held a slot leaves the `taken` record. The restarted serve's intake finds the branch moved and records `branchMoved`; ADR 1448 keeps a `taken` slot on that record, and a moved branch is checked no more, so no new run replaced it. Every check waited behind it until the record lapsed, up to 55 minutes.

## Decision
- **A slot counts in every lane but cancelled.** The count (`mergedTreesIn`) reads a `taken` or `waits` record of a batch that was sent to its fix step (brewing, or Stuck) as it reads one of a batch on tap, as long as its pull request has not ended and the record has not lapsed. The slot frees when the run released it, as ADR 1448 says. `batch.on_tap` still drops the record of an earlier stay on tap.
- **The log accepts the release of such a batch.** A `pull_request.base_check_slot` with the phase `released` is admitted for a batch in any lane but cancelled, and the run writes it when it stopped and the pull request has not ended. A cancelled batch counts for nothing at once, so it gets none, and the log refuses one.
- **A restarted serve frees the slot a killed serve left.** While no run of this serve is underway, each poll of the run queue releases a `taken` slot whose pull request's latest check is a conflict or a moved branch: no run holds it, and none would replace it. A slot whose pull request is still due keeps its place until it lapses (ADR 1448, as ADR 0539 says), since the intake hands that pull request on again and its run waits for a slot like any other.

## Why not an exception to "not before"
Naming the fix route as the one case where the slot frees at once would add a rule to the count (a batch off tap *and* sent to fix) and leave the cap over while the old run's processes are killed, which is the overrun ADR 1448 closes. Counting the lane the batch goes to is one condition less than the count had (`on_tap` only), and the release record already existed; only the log's refusal and the count's lane check change. A cancel stays the accepted window of ADR 1448's decision 12: the existing rule counts a cancelled batch for nothing, and a person's cancel is rare.

## Consequences
- The cap holds while a run is killed after a conflict that sends its batch to the fix step, and the check waiting behind it starts once the run stopped.
- A batch Stuck or brewing with a record of a serve that died holds its slot until the record lapses, at most 55 minutes, as a batch on tap did.
- A restarted serve frees at once the slot of a pull request the intake found conflicting or moved; one still due keeps it until it lapses.
- No field or phase is added to an event, and no setting or file: an existing Brewery changes nothing by hand.

## Alternatives considered
- **A liveness field on the slot record** (the serve's lease or a process id). It would let the fold free an orphan on any record, but adds a field to the event and a reader of liveness to the pure fold, for the one case the restarted serve's own poll can see.
- **Writing the release on the batch's way off tap.** The release would be written before the run stopped, so it would free the slot too soon.
