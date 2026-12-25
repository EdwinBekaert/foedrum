# 2244b. The effects pass, the gates before a start and the cleanup are modules of their own, given what they need by name

Date: 2026-12-25 · Status: Accepted · Amends [2244a](2244a-the-start-of-an-attempt-is-a-module-given-what-it-needs-by-name.md) (the effect ledger and its deadline are no longer in `driver.ts`: the effects pass holds them, and the driver passes them on)

## Context

`openDriver` in `src/engine/driver.ts` still held in one closure the passes over effects, what a scheduled attempt passes before it starts, and the cleanup of ended batches' worktrees.
Together they apply every effect and hold every gate before a start: a mistake there can write twice to GitHub, start a batch a person must approve first, or stop every batch.
Nothing said which variables of the closure each of them read or wrote.

## Decision

- The effects pass is `createEffectsPass` in `src/engine/driver-effects.ts`.
  It gives the driver `apply`, `noneDue`, `evaluationAwaited`, `ledger` and `withinDeadline`, and alone holds the waits for an evaluation issue and the chain that runs one pass at a time.
- The gates and the unrun ends before a start are `createStartGates` in `src/engine/driver-gates.ts`.
  It gives one function, `beforeStart`, which holds their order and answers `start`, `cancelled`, `refused`, `unrun` or `held`.
  The drive loop alone keeps which attempts it refused this drive, and decides whether it goes on with the batch's other steps.
- The cleanup of ended batches is `createDriverCleanup` in `src/engine/driver-cleanup.ts`.
  It alone holds the queue of ended batches, the run under way and the batches to clean again once their last lease is gone.
  The driver passes it the worktree cleanup it runs, tells it when a drive begins, an attempt ends, a drive has collected the ends and the run is to stop, asks whether it is cleaning a batch, and waits for the run to end.
- Each takes what it needs as named dependencies and shares no mutable variable with `openDriver` except through them, as the start of an attempt does ([2244a](2244a-the-start-of-an-attempt-is-a-module-given-what-it-needs-by-name.md)).
- What the rest of the driver uses too stays in `driver.ts` and is passed in, such as the batch leases, the heartbeat, the command issue, the records of a start and of an attempt that ends unrun, and whether a batch awaits a takeover.
- The modules import only types from `driver.ts`, so there is no import cycle ([ADR 1861](1861-npm-run-check-refuses-a-ring-of-imports-that-load-code-in-src.md)).
- `openDriver` keeps its signature and what it returns.

## Consequences

- No behaviour changes, so an existing Brewery has nothing to change by hand.
- The start of an attempt and the gates take the ledger the effects pass gives, so the driver creates that pass before them.
- Older records that place a moved function in `driver.ts` are not edited: `changedOrder` ([0368](0368-an-issue-changed-after-its-approval-asks-the-engineer-whether-to-continue.md)), `changedProof` ([1192f](1192f-a-proof-whose-source-issue-changed-asks-the-engineer-to-continue-or-skip.md)) and `secretInOrder` ([1727](1727-a-claimed-issue-s-text-is-scanned-for-secrets-before-any-brewer-reads-it.md)) are in `src/engine/driver-gates.ts`.

## Alternatives considered

- **Leave them in the closure:** what they read and write would stay unsaid.
- **Let the gates keep the drive loop's refused attempts:** they would share a set the drive loop writes, and what a refusal does to the batch's other steps would be decided in two places.
