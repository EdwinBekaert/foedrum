# 2244a. The start of an attempt is a module of its own, given what it needs by name

Date: 2026-12-24 · Status: Accepted

## Context

`openDriver` in `src/engine/driver.ts` was one closure, and the start of an attempt was a long stretch inside it: its worktree or checkouts, the merge of the base, the session it resumes, its limits, and the end and tip it leaves.
That code shared every variable of the closure, so nothing said which of them it read or wrote, and its guards could be reached only through a whole driver.

## Decision

- The start of an attempt is `createAttemptStarts` in `src/engine/driver-starts.ts`.
  It gives the driver `startAttempt`, `startAction`, `limitsOf`, `concluded` and `tipOf`.
- It takes what it needs as named dependencies (`AttemptStartsOptions`), and shares no mutable variable with `openDriver` except through them.
  It reads the folded state through `state()`, and the attempts the driver runs and started as the driver's own collections, read-only, never as copies, since the drive loop writes them after each start.
- What the rest of the driver uses too stays in `driver.ts` and is passed in: the lease reads and writes, the record of a start and of an attempt that ends unrun, the command issue, the heartbeat, the effect ledger and its deadline.
- The module imports only types from `driver.ts`, so there is no import cycle ([ADR 1861](1861-npm-run-check-refuses-a-ring-of-imports-that-load-code-in-src.md)); a function it needs from there is passed in.
- `openDriver` keeps its signature and what it returns, and its drive loop keeps the catch that ends a started attempt whose limits or runner start throw.

## Consequences

- No behaviour changes, so an existing Brewery has nothing to change by hand.
- Guards that no driver run reaches are tested on the module's own dependencies (`test/unit/driver-starts.test.ts`).
- `src/engine/driver-starts.ts` is the start of an attempt; `src/engine/driver-start.ts` stays the driver's own start on the store (`startDriver`).
- The Code lines of older records that name `resumption` ([0555](0555-a-lost-attempt-s-retry-resumes-only-when-no-run-of-it-goes-on-in-this-process.md)) or `tipOf` ([0478](0478-a-step-s-commits-end-at-the-tip-its-attempt-recorded-when-it-finished.md), [1798d](1798d-a-gauger-round-starts-at-the-latest-code-a-blocked-cellarman-s-tip-included.md)) in `driver.ts` are not edited: both functions are in `src/engine/driver-starts.ts`.

## Alternatives considered

- **Leave it in the closure:** what a start reads and writes would stay unsaid, in the code that decides whether an attempt starts once and whether a retry keeps the work of its session.
- **Move the lease and record functions with it:** the drive loop and the heartbeat use them too, so they would be passed back the other way.
