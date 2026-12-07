# 1249m. A test file may share the fields of an event, not the event

Date: 2026-12-07 · Status: Accepted

## Context
[ADR 1249e](1249e-a-test-file-keeps-no-builder-of-one-event.md) takes from a test file every private function that returns one event. Some files called such a function many times with fields no builder defaults: house-yeast-plans' `startedAt` set a session and a worktree on each of its ten starts, and handover's `inTree` did the same on eight.

## Decision
- **A test file may keep a function that returns the fields of an event, never the event.** Its caller passes them to the builder of the event's type, so each event is still written as `eventBuilders[type](…)` where the test reads it: `eventBuilders['step.started'](inTree('note', base))`.
- **A test that needs a field the schema refuses casts only that field**, as ADR 1249e says: flight-core's receipts hold only the turns and the duration its record reads.

## Consequences
- 19 more unit test files follow ADR 1249e: `fining`, `flight-core`, `follows-resumed-answer`, `gauger-findings`, `github-order-activity`, `guard-hand-back`, `guard-refusal`, `handover`, `house-yeast-plans`, `idle-line`, `intake-blocked-by`, `intake-brewed`, `intake-claim-opening`, `intake-releases`, `intake`, `kept-merge-line`, `kept-out-doc`, `kept-tests-merged-base` and `kept-tests-reader`.
- A field helper names no event type, so a reader sees the type at the call, not in the helper.

## Alternatives considered
- **Write every field out at each call.** Ten starts of house-yeast-plans would each repeat a session and a worktree of seven lines, and the one field that differs, the commit, would be hard to see.
