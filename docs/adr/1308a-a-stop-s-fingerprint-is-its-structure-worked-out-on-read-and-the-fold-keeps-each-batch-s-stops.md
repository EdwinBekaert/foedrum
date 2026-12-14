# 1308a. A stop's fingerprint is its structure, worked out on read, and the fold keeps each batch's stops

Date: 2026-12-09 · Status: Accepted · Amends [0025](0025-batch-lifecycle-stuck-reminders-and-rewind.md) (what the fold keeps of a batch's stops) · Amended by [1308b](1308b-the-fold-attaches-to-each-stop-the-command-that-resolved-it-and-stop-history-counts-stops-by-fingerprint.md)

## Context
Issue #245 asks that a stop which recurs is known again: the same step stopping the same way, whatever its summary or time says this time.
Nothing in the log tells two such stops apart from two different ones, and the fold keeps only the stop a batch is in.
This record is the first of the sub-orders of #245: the fingerprint, and the stops the fold keeps.
What a person is shown of them is the later sub-orders'.

## Decision
- **A pure fingerprint,** `stopFingerprint(reason)` (`src/engine/stop-fingerprint.ts`), is the reason's kind, its step where it has one, and its sub-kind, with no reason text, as decided on #1308.
  - A blocked stop is `blocked:<step>:<blockerKind>:<open|rounds-out>`, followed by `:push-rejected` when the remote refused its push (`pushRejected`).
  - A failed pull request is `pull_request_failed:<step>:<cause kind>`, or `no-cause` for the head's own checks.
  - A missed routing deadline is `routing`, and every other stop is `<kind>:<step>`.
  - It leaves out what differs each time: a summary, a time, a head, a pull request, a person, a count of attempts, a failing reading's `pass`.
- **It is worked out on read, never stored.** `batch.stuck` has no fingerprint field; the fold computes `stopFingerprint(reason)` from the stored reason as it reads each `batch.stuck`.
- **The fold keeps each batch's stops,** `Batch.stops`: the reason, its fingerprint and the order, counted from 1 in the order the fold met them.
  A `batch.stuck` that reminds a batch already Stuck is no stop of its own and adds none.
  The list stays when the batch moves on, and when it is cancelled.

## Why on read
- A stored field would be one that every `batch.stuck` recorded before it lacks, so a log holding an older stop could not be read without an optional field or a migration.
- The fingerprint is a pure function of facts the event already stores: the reason's kind, step and sub-kinds. Storing it would record nothing new.
- A later change of the rule fingerprints old stops again by the new rule, so a count of a fingerprint counts every stop by today's rule, never two rules mixed.

## Consequences
- A later reader can tell a stop that recurs from one that does not, by comparing fingerprints in a batch's `stops`.
- `batch.stuck` keeps its shape: every stored stop, old or new, loads and gets a fingerprint.
- The strict schema refuses a `batch.stuck` that carries a `fingerprint`.

### Migration
- No file in a Brewery changes, and nothing is migrated: the event log is read as it is.

## Alternatives considered
- **A stored `fingerprint` on `batch.stuck`:** a log written before it would not be read, and it repeats what the reason already holds.
- **An optional field:** a stop with none would need a second reading; before the first publish a new field is required.
- **Leave `pushRejected` out:** the decision on #1308 names it among the parts, and a stop whose push the remote refused recurs for another cause than the same stop without it.
- **Count a reminder as a stop:** a reminded stop would look like a stop that recurs.
