# 1308a. A stop has a fingerprint of its structure, and the fold keeps each batch's stops

Date: 2026-12-09 · Status: Accepted · Amends [0025](0025-batch-lifecycle-stuck-reminders-and-rewind.md) (the shape of `batch.stuck`)

## Context
Issue #245 asks that a stop which recurs is known again: the same step stopping the same way, whatever its summary or time says this time.
Nothing in the log tells two such stops apart from two different ones, and the fold keeps only the stop a batch is in.
This record is the first of the sub-orders of #245: the fingerprint, and the stops the fold keeps.
What a person is shown of them is the later sub-orders'.

## Decision
- **A pure fingerprint,** `stopFingerprint(reason)` (`src/engine/stop-fingerprint.ts`), is the reason's kind, its step where it has one, and its sub-kind: a blocked reason's `blockerKind` and whether it carries `roundsOut`, a failed pull request's `cause` kind or none.
  It leaves out what differs each time: a summary, a time, a head, a pull request, a person, a count of attempts.
  It also leaves out the flags that say how a stop is retried: a blocked reason's `pushRejected` and a failing reason's `pass`.
- **`batch.stuck` carries it,** a required `fingerprint` that decide fills in `stick` and on the reminder, from the reason it records.
  A reminder repeats its stop's reason, so it repeats its fingerprint.
- **The fold keeps each batch's stops,** `Batch.stops`: the reason, the fingerprint the event recorded and the order, counted from 1 in the order the fold met them.
  A `batch.stuck` that reminds a batch already Stuck is no stop of its own and adds none.
  The list stays when the batch moves on, and when it is cancelled.

## Consequences
- A later reader can tell a stop that recurs from one that does not, by comparing fingerprints in a batch's `stops`.
- `batch.stuck` gains a required field (`schemas/event.json`); an older Foedrum cannot read an event log that holds it, and a log written before it is not read.

### Migration
- No file in a Brewery changes, and nothing is migrated: nothing old has to keep working before the first publish.

## Alternatives considered
- **Work the fingerprint out when it is read, with no field:** the maintainer asked that it is recorded on the stop, so it does not change when the rule that makes it does.
- **An optional field:** a stop with none would need a second reading; before the first publish a new field is required.
- **Count a reminder as a stop:** a reminded stop would look like a stop that recurs.
