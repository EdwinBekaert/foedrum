# 1399. `foedrum status` counts the check slots as the driver does and names the cap serve runs with

Date: 2026-12-05 · Status: Accepted · Amends [0526](0526-a-brewery-caps-how-many-check-steps-run-at-once.md) (what `foedrum status` counts, which cap it reads, and which waiting checks it names), [0539](0539-the-check-of-an-open-pull-request-s-merged-tree-takes-a-check-slot.md) (the merged-tree line gains the cap that takes effect at the next serve start, and its queue follows the leases) and [0037](0037-attempt-worktrees-in-the-engine-and-driver-locks.md) (the holder file of a driver's lock also records its cap on check steps) · Amended by [1597](1597-an-agent-is-named-in-models-jsonc-the-brewery-names-the-one-its-brewers-run-on-and-a-usage-limit-waits-for-the-engineer.md), [1758](1758-limits-hold-answers-and-continued-stuck-orders-held-pushes-retry-ci-step-named-counts-live.md), [1788](1788-a-brewer-s-own-test-run-takes-a-check-slot-while-it-runs.md) and [2131](2131-an-attempt-that-cannot-reach-github-at-its-start-waits-and-tries-again-and-spends-no-attempt.md)

## Context
On 2026-12-03, between 20:30 and 20:53 UTC, `foedrum status` said `green #17 waits for a check slot (1 of 4 running)` and `(2 of 4 running)` while checks waited, and it was wrong twice.
- **The cap.** `checkConcurrency` went from 2 to 4 in foedrum.jsonc at 20:05 UTC. Serve reads foedrum.jsonc once, at its start, and was not restarted, so it still gave out 2 slots; status reads foedrum.jsonc at every call and showed 4.
- **Brett's runs.** The driver counts a Brett step's mutant runs toward the cap (`takesCheckSlot`, ADR 0526); status built its slots without it, so its "N running" left them out.

The replays showed no slot left free: each waiting check started as one ended, in deadline order. The wrong count made the waits look like a fault.

## Decision
- **Brett's runs come from one place.** `mutatesIn` (`src/cli/attempt-brewers.ts`) says whether an attempt's brewer proposes mutants. The driver's wiring takes it through `attemptBrewers(…).mutates` as `takesCheckSlot`; `foedrum status` takes it through `CliContext.takesCheckSlot`, which `cliFromCheckout` fills from the same function over the Brewery's brewers and the state it prints. A change to which steps take a slot reaches both.
- **Status counts under the cap serve runs with.** Serve records the `checkConcurrency` it read in the holder file of its lock, `<workRoot>/drivers/cellar.holder.json` (`checkConcurrency`, optional: a Brewery with no cap records none), which `lockDriver` writes under the lock at the start. `foedrum status` reads it through `driverCheckConcurrency` while the Cellar's lock is held, so the file of a serve that died holds no one; it counts and places the waiting checks under that cap. A holder file that is missing or broken gives no cap; one that cannot be read for another reason (ENOENT aside) fails the command with that error, so status never counts under foedrum.jsonc's cap without saying that it could not read serve's.
  When foedrum.jsonc now names another cap, each waiting check says so: `green #17 waits for a check slot (2 of 2 running; checkConcurrency 4 takes effect at the next serve start)`, and so does the merged-tree line. When foedrum.jsonc names no cap now, it says `no checkConcurrency takes effect at the next serve start`.
  No new store: the holder file existed, for a refusal's message, and is written at the one moment serve reads its cap.
- **Status places the waiting checks behind the checks a driver would start.** It passes `waitsForSlot` the filter the driver passes, as far as it can know it: a check waits only behind the checks of batches that hold a live batch lease. The other half of the driver's filter, a Brett step a closed usage window holds, needs the brewers' models and the usage windows the status command does not load, so status still places a check behind such a Brett step. That step is rare (a window closed while a Brett step is due) and the check starts when the window's Brett step ends or the window reopens; the count of running checks is not affected.
- **The watch board counts the same.** `status --watch` builds its slots at each board through the same `breweryCheckSlots` as `foedrum status`, from the state it has just folded and the batch leases it has just read from the store, so it names Brett's runs, serve's cap and the leased queue as `foedrum status` does. Both pass the clock the driver passes, so a merged tree's record that lapsed by its deadline counts in neither.
- **A restart keeps the new serve's holder file.** A driver's `release()` removes its holder file only while the file still holds its own `pid` and `startedAt`: a serve that restarts takes the lock and writes its file before the old one has let go, and the old one would otherwise delete the cap the new one recorded.
  A serve with no cap, while foedrum.jsonc now names one, is not told from no serve: status counts under foedrum.jsonc's cap, which a Cellar that is not capped does not hold.
  An interactive `foedrum brew` records no cap; only the Cellar's is read.

## Consequences
- The line status says for a waiting check is the driver's own count, or says why it is not.
- Existing Brewery: nothing by hand. A serve that started before this change wrote a holder file without the cap, so status counts under foedrum.jsonc's, as before, until serve restarts; the file is read as it is, and writing the cap needs no migration.
- `DriverHolder` gains an optional field; `lockDriver` writes it only when given one.

## Alternatives considered
- **A new store or event for the cap serve runs with.** The holder file is written at the one moment serve reads the cap and is gone with its lock; an event would outlive a serve that died.
- **Status reading the cap by asking the running serve.** A command and serve share the store and the work root's files only; none carries a question to the running process.
- **Status loading the usage windows and the brewers' models to pass the whole `starts`.** The driver's filter has two halves; the second would bring the models into a read-only command for a case that never changes a count.
