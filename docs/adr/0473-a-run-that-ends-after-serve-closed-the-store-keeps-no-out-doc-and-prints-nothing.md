# 0473. A run that ends after serve closed the store keeps no out doc and prints nothing

Date: 2026-11-30 · Status: Accepted · Amends [0103](0103-out-docs-reach-the-state-branch-through-the-store.md) (what happens to an out doc read after the store closed), [0063](0063-foedrum-serve-its-configuration-and-wiring.md) (what closing the driver leaves to the runs it stopped)

## Context
Ctrl+C on `foedrum serve` stops every running attempt and closes the store (`closeOpened`).
A stopped brewer's run still ends, after the close, and ADR 0103 has its out doc kept for the state branch through the store before its `step.finished`.
On 2026-11-27 that printed `the out doc of foedrum-1175 mutants#1 was not kept for the state branch: database is not open`.
Nothing more was lost, since a stopped attempt's end is not recorded (ADR 0033, ADR 0063), but the line reads as a failure.

## Decision
- `closeOpened` marks the wiring closed before it stops the driver and closes the store.
- `keepOutDocs` takes a check, `closed`, and when it is true as an attempt ends, the end goes on without its out doc text, as in ADR 0103, and without a handover: the out doc is not kept, nothing is written to the store, and nothing is reported.
- While the store is open, a keep that fails is still reported as before.
- Windows' `Terminate batch job (Y/N)?` question from cmd.exe stays: it guards against a Ctrl+C by mistake.

## Consequences
- Serve's stop prints no line for a run that ends after the close.
- `brew`, `apply-effects` and `resume` close the store through the same `closeOpened`, so they let such a run go the same way.
- Code: `closeOpened` and `wireDriver` in `src/cli/driver-wiring.ts`, `keepOutDocs` in `src/engine/kept-out-docs.ts`.
- By hand in an existing Brewery: nothing, since the change is in the code that closes the store and no file or setting of a Brewery is read differently.
