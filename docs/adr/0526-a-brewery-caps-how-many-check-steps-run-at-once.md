# 0526. A Brewery caps how many check steps run at once

Date: 2026-12-03 · Status: Accepted · Amends [0206](0206-a-run-out-usage-window-holds-every-brewer-attempt-until-it-reopens.md) (a check that waits for a slot is another wait the supervisor does not expire) and [0435](0435-a-driver-moves-an-unstarted-attempt-s-deadline-on-a-round-that-dismisses-every-finding-needs-no-commit-and-a-brewer-may-git-rm.md) (a check whose slot comes is another case that moves an unstarted attempt's deadline) and [0429](0429-a-brewing-batch-no-step-of-which-has-started-reads-as-ready-and-recipe-and-order-check-the-brewery-s-files-first.md) (a Ready batch whose check waits for a slot says so in `foedrum status` and the watch board) · Amended by [0464](0464-a-paused-order-holds-no-open-order-slot-and-a-continued-one-waits-for-the-next-free-one.md), [0539](0539-the-check-of-an-open-pull-request-s-merged-tree-takes-a-check-slot.md), [1399](1399-foedrum-status-counts-the-check-slots-as-the-driver-does-and-names-the-cap-serve-runs-with.md), [1758](1758-limits-hold-answers-and-continued-stuck-orders-held-pushes-retry-ci-step-named-counts-live.md), [1788](1788-a-brewer-s-own-test-run-takes-a-check-slot-while-it-runs.md) and [2131](2131-an-attempt-that-cannot-reach-github-at-its-start-waits-and-tries-again-and-spends-no-attempt.md)

## Context
The Brewery's `concurrency` ([ADR 0068](0068-the-intake-in-foedrum-serve-brewery-orders-and-routing-by-label.md)) caps how many batches brew at once, not what they run.
Every batch's check step starts as soon as it is due, so with seven batches brewing, five or six greens ran the test suite at the same time on 2026-12-03, on one laptop.
A green whose tests take a few minutes alone took 17.7–19.4 minutes, and its integration run was then killed at the step's 30-minute deadline; six batches each lost a green to that deadline within two hours (#1368).
Brewers mostly wait on the model and cost little CPU; check steps are what saturate the machine.

A scheduled attempt's deadline is set when it is scheduled and kept at its start, so a check that waited for others would start with less of its time, or expire while it waits.

## Decision
- **`checkConcurrency` in foedrum.jsonc** (1 to 20; no cap without it) caps the check-step attempts that run at once, across every batch, and a Brett step's, whose mutants run the repository's tests (`takesCheckSlot`, its brewer's output schema).
  Other brewer steps and actions are not counted and never wait for it.
  The check of a pull request's merged tree (`src/cli/merged-check-run.ts`), which the intake runs outside any step, is not counted either; when #1382 comes, it will bring it under the cap, and test the Brett step through serve's wiring.
- **The count is the folded state's**: the check-step attempts started and not ended, of every brewing batch (`runningChecks`, `src/engine/check-slots.ts`). `serve`, each `foedrum brew` and the status board read the same count with no event of their own.
  Two drivers that each start a check in the same instant can run one over the cap; each counts again before its next start.
- **A due check waits** while the cap is full, or while the checks that wait before it take the free slots (`waitsForSlot`).
  They wait in the order of their deadlines: the ones they were scheduled with, unless a take, a continue or a reopen gave one a later deadline.
  A check waits only behind the checks of batches a driver holds with a live lease, and not behind a Brett step a closed usage window holds ([ADR 0206](0206-a-run-out-usage-window-holds-every-brewer-attempt-until-it-reopens.md)), which waits for the window, not for a slot. So a batch no driver drives (a `foedrum brew` that stopped) holds no slot back, and its own check is not spared: its deadline holds as before; a held Brett step whose deadline passed while it waited does not take the first place; a paused batch's check takes no place among them.
- **Its deadline counts from its start**: while a check waits in that queue, the supervisor does not expire it; when its slot comes, the driver records `step.rescheduled` with a deadline from now (`check_slot`), from the recipe the attempt was scheduled under ([ADR 0260](0260-an-attempt-s-out-doc-comes-from-the-recipe-it-was-scheduled-under.md)), once per attempt and driver.
  From then on its deadline holds as any other's, so a start that keeps failing runs it out and the batch goes Stuck.
  The wait is not without one: a check waits only on started checks and on the waiting checks of batches a driver holds, each with its deadline; a check whose step still waits for its earlier attempt's lease ([ADR 0055](0055-a-step-waits-for-the-lease-of-its-abandoned-attempt.md)) keeps its place, until that lease ends.
- **Where it shows:** `foedrum status` and the watch board say `green #3 waits for a check slot (2 of 2 running)` where they would say a batch is ready or a step scheduled; they read the cap from foedrum.jsonc, count every batch as held and Brett's attempts not, and say nothing of a slot for a paused batch's check. `foedrum doctor` prints `Check steps at once: at most 2 (checkConcurrency, ADR 0526)`, or `no cap (checkConcurrency unset, …)`.
- **`serve` reads the cap at its start**, as the rest of foedrum.jsonc: a change takes effect at its next start.

## Consequences
- An existing Brewery runs as before until it sets the cap: with none, every due check starts at once and its deadline counts from when it was scheduled.
  The maintainer sets `"checkConcurrency": 2` in the Brewery's foedrum.jsonc by hand after the merge; serve reads it at its next start.
- Under a cap every check start records one `step.rescheduled` more.
- A check that waits keeps its batch Brewing; the status comment shows it scheduled as before.
- A start refused after its slot came (a lease another driver holds, a worktree that cannot be made) keeps its slot's deadline, once per attempt, so a start that keeps failing still runs out.
  Its deadline is then later than it was, and the supervisor no longer spares it, so it can expire while it waits behind others for a slot again; that wait is bounded by its own deadline, and rare.
- A Brett step that waits for its slot while its order's issue cannot be read is not started and is spared; the batch is marked failing and goes Stuck as [ADR 0335](0335-a-batch-that-keeps-failing-is-marked-after-an-hour-and-stuck-when-a-reading-hides-its-deadline.md) says, since the reading hides its deadline.

## Alternatives considered
- **A cap per driver, in its memory.** `serve` and `foedrum brew` would each allow the cap, and the board could not say who waits.
- **Moving the deadline of a waiting check at each pass.** An event per pass per waiting check, where one at its start does.
