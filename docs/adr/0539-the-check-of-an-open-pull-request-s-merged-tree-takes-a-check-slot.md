# 0539. The check of an open pull request's merged tree takes a check slot

Date: 2026-12-04 · Status: Accepted · Amends [0526](0526-a-brewery-caps-how-many-check-steps-run-at-once.md) (the check of a pull request's merged tree is counted under the cap and waits for a slot, and the count has an event of its own for it) and [0203](0203-an-open-pull-request-s-checks-run-on-its-merged-tree-when-its-base-moves.md) (its run waits for a slot before it starts, under a cap)

## Context
[ADR 0526](0526-a-brewery-caps-how-many-check-steps-run-at-once.md) caps the check steps and Brett's attempts that run at once, and leaves out the check of an open pull request's merged tree: the intake runs it outside any step (`src/cli/merged-check-run.ts`), so it has no attempt to hold a slot with.
It runs the repository's whole `test` check after the base moves under an open pull request, the heaviest run there is, so on a busy Brewery it still came on top of the capped greens (#1382).

What records a run, `pull_request.base_checked`, is written when it ends, and `foedrum brew` runs no merged-tree check, so a count held in serve's memory would miss every brew and the board.

## Decision
- **A new event, `pull_request.base_check_slot`** (`batchId`, `pullRequest`, `phase` of `waits` or `taken`, `deadlineAt`, and `lapsesAt` on a wait written again), recorded by the merged-check run (`createMergedChecks`) under a cap. The fold keeps the latest one on the batch (`baseCheckSlot`) and drops it when `pull_request.base_checked` records the same pull request, or when the batch is put on tap again; the record of another pull request of the batch stays.
  A run has no step of its own: a batch's merged-tree check is one reference, `mergedTreeRef(batchId)`, whose step id no recipe step can have.
- **The check of a merged tree is counted and queued with the check steps** (`src/engine/check-slots.ts`): `taken` counts in `runningChecks`, and `waits` takes a place in the queue, by its deadline as the scheduled checks do. A record of a pull request that ended, or of a batch that left tap, counts for nothing.
  Its deadline is the longest a run may take from the moment it began to wait (`MOST_RUN_MS`, [ADR 0203](0203-an-open-pull-request-s-checks-run-on-its-merged-tree-when-its-base-moves.md)); the run's own deadline still counts from its start, as `mergedCheckRun` sets it.
- **The run waits behind what a driver would start**: serve takes the cap, the Brett step's count included, and the driver's own reading of which scheduled checks it would start (a batch it holds with a live lease, no closed usage window) from the driver, so a check no driver starts holds the merged-tree check back no more than it holds a check step back ([ADR 0526](0526-a-brewery-caps-how-many-check-steps-run-at-once.md)). The merged tree's own record asks no lease of its batch, since serve runs it and no driver starts it.
- **A record lapses at its deadline**, where the slots read the time (the driver's and serve's do): a `waits` or a `taken` that a stopped serve left behind then holds no slot and takes no place, so no check step waits longer than the longest a run may take. A wait that outlasts its record, because serve still waits, writes it again with its first `deadlineAt`, which is its place, and a `lapsesAt` the longest a run may take from now, which is where the record lapses then: the check keeps its place in the queue, which a new deadline would send to the back behind the checks that came after it. The status board reads no time and counts every record until its pull request is checked.
- **The run waits for its slot** (`takesSlot`, `src/engine/merged-checks.ts`): each time the run queue is polled, a due run records `waits` unless its batch already queues one, and starts when the cap and the checks that wait before it leave a slot, recording `taken` first. A run that waits stays queued and the next one may take a free slot before it. A run that held a slot when serve stopped records `waits` again and takes its place like any other. The run still starts one at a time.
- **Where it shows:** the batch's line, On tap, says `merged-tree check waits for a check slot (2 of 2 running)` after the pull requests it waits for, in `foedrum status` and the watch board, until its check is recorded. With no cap nothing is recorded and nothing is said.
- **Serve's wiring is tested for the Brett step too**: serve takes its slots from the driver, which counts a Brett step as the wiring says (`takesCheckSlot: attempts.mutates`), so a Brett step holds the merged-tree check, and a test through serve's own wiring with a mutating brewer under a cap holds that.

## Consequences
- With no `checkConcurrency`, the merged-tree check starts at once, records no slot event, and the board says nothing.
- A merged-tree check is recorded twice more under a cap (`waits`, `taken`).
- A check that was due when serve stopped leaves a record that counts for at most the longest a run may take; a `foedrum brew` in that time counts it. A pull request that is checked since, ended, or whose batch left tap, ends the count at once.
- Another process may take a free slot in the same instant, as two drivers may ([ADR 0526](0526-a-brewery-caps-how-many-check-steps-run-at-once.md)).

## Alternatives considered
- **The merged-tree check as a step of the batch.** It runs when the batch is On tap, which has no steps to schedule, and a step would put an attempt, a lease and a worktree on what a run needs none of.
- **Counting from serve's memory.** `foedrum brew` and the board would not see it.
- **Holding the slot in `pull_request.base_checked`.** It is written when the run ends, so it cannot say that a run waits or runs.
