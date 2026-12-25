# 2287b. With test-first off, the Cellarman adds no test to an older file and does not end blocked for it

Date: 2026-12-25 · Status: Accepted · Amends [2280](2280-with-test-first-off-a-mutant-step-s-survivor-round-goes-to-the-first-step-that-ran.md) (the Cellarman is also told where a survivor's test goes) and [0541](0541-the-cellarman-writes-a-failing-test-before-code-the-gauger-s-tests-do-not-reach-and-runs-testchanged-before-it-ends.md) (a test that belongs in an older test file is a finding for the Gauger only where there is a Gauger)

## Context

In a survivor round with test-first off, the Cellarman was told to add or strengthen a test and that a test file from before the batch stays unchanged, but not where the test goes (ADR 2280).
Its prompt said that a test that belongs in an older test file is a finding for the Gauger.
The batch skipped the Gauger, so a Cellarman that ended blocked with that finding left the batch Stuck.

## Decision

With test-first off, the Cellarman puts the test in a test file the batch added, or a new one, also when it belongs in an older file, and does not end blocked for that.
The text of the survivor round (`KILL_THE_SURVIVORS`, `src/brewers/attempt-routes.ts`) says so, and so does the rule of `defaults/brewers/cellarman.md` that every changed line runs under a test.
With test-first on, a test that belongs in an older test file stays a finding for the Gauger.

The Cellarman's version rises, as its prompt changed.

## Consequences

- A test may sit in another file than the one it belongs in.
- A test file from before the batch still stays unchanged by the Cellarman.
- Existing Brewery: the survivor round's text comes from the engine, so it needs nothing by hand; a Brewery that overrides `cellarman.md` copies the sentence in.

## Alternatives considered

- **Keeping the finding for the Gauger.** With the Gauger skipped, no step takes it, and the batch is Stuck.
