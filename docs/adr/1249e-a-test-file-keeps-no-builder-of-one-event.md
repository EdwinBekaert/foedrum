# 1249e. A test file keeps no builder of one event

Date: 2026-12-07 · Status: Accepted

## Context
[ADR 1249a](1249a-a-test-builds-an-event-with-the-builder-of-its-type.md) gave each `Event` type a builder in `test/helpers/events.ts`, and left the test files that write events as literals to later changes. Many of those files also kept private functions that build events: some return one event (`ordered`, `ended`), others a list of events that sets a scene (rack's `onTap`, ready-set's `started`).

## Decision
- **A test writes no event as an object literal.** It calls `eventBuilders` or `recipeChosenBy` with every field it reads, so a builder's default never moves an expected value.
- **A test file keeps no private function that returns one event.** Its calls are written out with the builder of the event's type.
- **A helper that returns a list of events, a scenario, may stay.** It builds each of its events with the builders.
- **A test that needs an event the schema refuses casts only the field that breaks it**, never the whole event.

## Consequences
- 17 unit test files follow it: `admit-offered-unknown-batch`, `attempt-plan`, `attempt-plan-findings-route`, `attempt-plans-gauger-handled`, `attempt-plans-order-comments`, `batch-leases`, `batch-resumed-findings`, `check-no-runner-edges`, `check-slot-status`, `check-slots-open-orders`, `decide-wind-down-fix`, `merged-check-slot-cancelled`, `order-changes`, `rack`, `ready-set`, `serve-reply-rerun` and `sub-order-merged`.
- Written-out calls make a file longer: an event repeated across a file's tests can be a named constant.

## Alternatives considered
- **Remove the scenario helpers too.** Each call of rack's `onTap` would be four events written out, and the scene the helper names would be lost.
- **Keep the one-event helpers, built on the builders.** A file would then keep its own vocabulary for one event beside the builder's, which ADR 1249a set out to end.
