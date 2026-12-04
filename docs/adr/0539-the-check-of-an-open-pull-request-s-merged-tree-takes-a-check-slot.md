# 0539. The check of an open pull request's merged tree takes a check slot

Date: 2026-12-04 · Status: Accepted · Amends [0526](0526-a-brewery-caps-how-many-check-steps-run-at-once.md) (the check of a merged tree is counted and waits in the same queue) and [0203](0203-an-open-pull-request-s-checks-run-on-its-merged-tree-when-its-base-moves.md) (a run records that it waits and holds a slot before its end, under a cap)

## Context
[ADR 0526](0526-a-brewery-caps-how-many-check-steps-run-at-once.md) caps how many check steps and Brett steps run at once, and leaves out the check of an open pull request's merged tree, which serve runs outside any step ([ADR 0203](0203-an-open-pull-request-s-checks-run-on-its-merged-tree-when-its-base-moves.md)).
It runs the repository's whole `test` check each time main moves under an open pull request, the heaviest run there is, so on a busy Brewery it still came on top of the capped greens (#1382).

Its only record is `pull_request.base_checked`, written when a run ends, so nothing in the ledger said that a run waited or ran: no record could hold a slot.
It is no step either: a batch's steps are its recipe's, and the check belongs to a pull request On tap.

## Decision
- **One new event, `pull_request.base_check_slot`**, with the batch, the pull request, a `phase` (`waits` or `taken`) and a `deadlineAt`. The fold keeps the latest one per batch (`Batch.baseCheckSlot`), and the next `pull_request.base_checked` of that pull request clears it.
- **Under a cap, a run takes its slot as a check does.** When serve's merged checks (`createMergedChecks`, given the driver's `CheckSlots`) find a due run, they record `waits` (once), then ask `waitsForSlot` with a place of the run's own (`mergedTreeRef`): the cap is full, or the checks before it take the free slots. A run that waits stays queued, and the next due run may take a slot it is not first for; when its slot is free the run records `taken` and starts.
- **The count and the queue are the folded state's.** `runningChecks` counts the `taken` ones with the started check steps, so every driver's greens wait for it; `waitsForSlot` places a `waits` one among the scheduled checks by `deadlineAt`. A record of a pull request that ended, or of a batch no longer On tap, holds and waits for nothing.
- **Its deadline is the most a run may take** (`MOST_RUN_MS`, 55 minutes) from the record, as the run's own deadline counts from its start; it only orders the queue, and the run keeps its own.
- **Where it shows:** the batch's line in `foedrum status` and the watch board adds `merged-tree check waits for a check slot (2 of 2 running)` after the pull requests it waits for to be merged.
- **No cap:** nothing is recorded and the run starts at once, as before.
- The Brett step's wiring through serve (`takesCheckSlot`) is held by a serve test with a mutating brewer under a cap.

## Consequences
- Under a cap every run records two events more, `waits` and `taken`; `pull_request.base_check_slot` is a new event: an older Foedrum cannot read a log or state branch that holds one.
- A run stopped, or a serve killed, after `taken` leaves its record: the slot stays counted, and a `foedrum brew` of another batch waits for it, until serve starts again, whose first pass hands the run on again (nothing recorded its end) and which records `waits` over it, or until the pull request ends or is checked. A check of a merged tree is not spared by a driver's lease, as a step's is, since it has none.
- A waiting run holds back the greens behind its `deadlineAt`, as any waiting check does, until serve starts it; with no serve running, a stale `waits` does the same.
- Two writers that take a slot in the same instant can run one over the cap, as [ADR 0526](0526-a-brewery-caps-how-many-check-steps-run-at-once.md) says of two drivers.

## Alternatives considered
- **Counting the run in serve's memory.** `foedrum status` and each `foedrum brew` could not see it, and the batch's line could not say it waits.
- **A step of its own in the batch.** A batch's steps are its recipe's, and the check belongs to a pull request, of which a batch may hold several.
- **Recording the run's start, with no wait.** The board could not say that it waits, and it would not stand among the waiting checks by a deadline.
