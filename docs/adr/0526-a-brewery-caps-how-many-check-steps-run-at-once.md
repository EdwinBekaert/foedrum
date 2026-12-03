# 0526. A Brewery caps how many check steps run at once

Date: 2026-12-03 · Status: Accepted · Amends [0206](0206-a-run-out-usage-window-holds-every-brewer-attempt-until-it-reopens.md) (a check that waits for a slot is another wait the supervisor does not expire, and it gets its deadline at its start)

## Context
The Brewery's `concurrency` ([ADR 0068](0068-the-intake-in-foedrum-serve-brewery-orders-and-routing-by-label.md)) caps how many batches brew at once, not what they run.
Every batch's check step starts as soon as it is due, so with seven batches brewing, five or six greens ran the test suite at the same time on 2026-12-03, on one laptop.
A green whose tests take a few minutes alone took 17.7–19.4 minutes, and its integration run was then killed at the step's 30-minute deadline; six batches each lost a green to that deadline within two hours (#1368).
Brewers mostly wait on the model and cost little CPU; check steps are what saturate the machine.

A scheduled attempt's deadline is set when it is scheduled and kept at its start, so a check that waited for others would start with less of its time, or expire while it waits.

## Decision
- **`checkConcurrency` in foedrum.jsonc** (1 to 20; no cap without it) caps the check-step attempts that run at once, across every batch.
  Brewer steps and actions are not counted and never wait for it.
- **The count is the folded state's**: the check-step attempts started and not ended, of every brewing batch (`runningChecks`, `src/engine/check-slots.ts`). `serve`, each `foedrum brew` and the status board read the same count with no event of their own.
  Two drivers that each start a check in the same instant can run one over the cap; each counts again before its next start.
- **A due check waits** while the cap is full, or while the checks that wait before it take the free slots (`waitsForSlot`).
  They start in the order of their deadlines, which under a cap are the ones they were scheduled with, so the check scheduled first starts first; a paused batch's check takes no place among them.
- **Its deadline counts from its start**: under a cap, the supervisor expires no check that has not started, and the driver records `step.rescheduled` with a deadline from now (`check_slot`) right before the check starts.
  The wait is not without one: a check waits only on started checks, each with its deadline.
- **Where it shows:** `foedrum status` and the watch board say `green #3 waits for a check slot (2 of 2 running)` where they would say a batch is ready or a step scheduled, and `foedrum doctor` prints `Check steps at once: at most 2 (checkConcurrency, ADR 0526)`, or `no cap (checkConcurrency unset, …)`.

## Consequences
- An existing Brewery runs as before until it sets the cap: with none, every due check starts at once and its deadline counts from when it was scheduled.
  The maintainer sets `"checkConcurrency": 2` in the Brewery's foedrum.jsonc by hand after the merge; serve reads it at its next start.
- Under a cap every check start records one `step.rescheduled` more.
- A check that waits keeps its batch Brewing; the status comment shows it scheduled as before.

## Alternatives considered
- **A cap per driver, in its memory.** `serve` and `foedrum brew` would each allow the cap, and the board could not say who waits.
- **Moving the deadline of a waiting check at each pass.** An event per pass per waiting check, where one at its start does.
