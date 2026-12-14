# 1308b. The fold attaches to each stop the command that resolved it, and `stopHistory` counts stops by fingerprint

Date: 2026-12-09 · Status: Accepted · Amends [1308a](1308a-a-stop-s-fingerprint-is-its-structure-worked-out-on-read-and-the-fold-keeps-each-batch-s-stops.md) (what a stop in `Batch.stops` holds) · Amended by [1308d](1308d-foedrum-stuck-ends-with-the-counts-of-stops-by-fingerprint.md)

## Context
Issue #1308 asks what a person did to move a stop on, and whether it worked.
`batch.resumed`, `batch.rewound`, `batch.approved` and `batch.cancelled` already record the command, who chose it and from where, so no event is new.
This record is the second of the sub-orders of #1308: the fold keeps that on the stop, and a pure function reads the store's stops by fingerprint.

## Decision
- **A stop's `resolution`** is set when the batch leaves the Stuck lane by `batch.resumed` (`retry`, `skip`, `answer`, `recipe`, `lauter`), `batch.rewound` (`rewind`, with its `toStepId`), `batch.approved` (`approve`, the approval of a plan) or `batch.cancelled` (`cancel`), and holds `command`, `by` and `via`.
  - It is set on the stop the batch was in, never on a later one; a stop that is still open has none.
  - A cancel of a batch that is not Stuck resolves no stop.
- **`worked` is kept only for a retry and a rewind, and is absent while it is not yet known.**
  - Its step is the rewind's `toStepId`, or the step a retry schedules again, which is the stop's own step.
  - It becomes `true` when an attempt of that step succeeds after the resolution.
  - It becomes `false` when the batch stops again at that step before that, as a new stop, never a reminder, and the stop comes from the step's own result: every kind but `stopped`, `order_changed` and `waiting_for_session`.
  - A stop at another step, a stop of those three kinds (a person's stop, an order edited before the attempt starts, a wait for a session), or a step that succeeds elsewhere, leaves it unknown; once it is set, nothing changes it.
- **`stopHistory(state)`** (`src/engine/stop-history.ts`) reads `state.batches` and returns, for each fingerprint, the stops, the stops in each batch, the stops a person resolved, and of those how many worked and how many failed.
  - It changes nothing it reads, and counts every stop of every batch once.
  - Nothing calls it yet: a later sub-order of #1308 reads it.

## Consequences
- A later reader can say how often a stop recurred, how people moved it on, and how often that held.
- `batch.stuck`, `batch.resumed`, `batch.rewound`, `batch.approved` and `batch.cancelled` keep their shapes, and nothing is migrated: the event log is read as it is.

## Alternatives considered
- **A new event that records each resolution:** the events already record it, and a second record of one fact can disagree with the first.
- **`worked` for a skip, an answer, a recipe, a lauter or an approval:** they go to no one step whose success shows they worked.
- **Judge a rewind by the next stop of the batch, whatever its step:** a stop at another step would say nothing of the step the rewind went back to.
