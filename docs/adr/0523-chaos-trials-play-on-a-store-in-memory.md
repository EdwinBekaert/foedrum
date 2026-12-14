# 0523. Chaos trials play on a store in memory

Date: 2026-12-03 · Status: Accepted · Amends [0033](0033-chaos-tests-effects-found-by-key-and-leases-at-start.md) (the harness plays on an SQLite store in memory, not on a file), [0051](0051-chaos-runs-on-the-real-driver-with-two-drivers-and-a-terminal.md) (it chooses the in-memory database it set aside) and [0134](0134-the-red-proof-runs-once-the-review-drops-its-coverage-delta-and-property-and-chaos-run-on-one-leg-per-pull-request.md) (the chaos tests' platform edge is no longer the SQLite file) · Amended by [1527](1527-the-driver-lock-s-real-process-tests-go-and-a-worker-thread-holds-the-lock-in-its-unit-test.md)

## Context
ADR 0033 played the chaos harness on an SQLite file, closed after a kill and opened again by the restarted driver.
Since the harness moved onto the real driver (ADR 0051), it opens one connection for the whole run, which every driver process sees through its life, and a restart reads nothing from the file (`openChaosEngine`, `test/helpers/chaos.ts`); the drivers' locks are fakes.
ADR 0051 set an in-memory database aside, with no clear gain once the run had one connection.
So the file only cost time: each trial made a folder, opened a store on disk and ran all its migrations, then removed the folder.
An open took 10.5 to 14.2 ms on disk against 2.9 to 4.2 ms in memory, and the store was 41 % of the shrink tests' self time in a full run on 2026-12-03 (#1357).
ADR 0134 still names "the SQLite file and the driver lock" as the chaos tests' one platform edge, which the 5 runs of `npm run check` exercise on every leg.

## Decision
- **A chaos trial plays on a store in memory**: `trialChaos`, `shrinkChaos`, `checkSeed` and `holdsAcrossKills` (`test/helpers/chaos-shrink.ts`) open the engine on `':memory:'`, and take no folder.
  The kill tests (`test/chaos/kills.test.ts`) and the drivers' coverage test do the same.
- **A trial that tests the store's file stays on disk**: the pull request chaos tests (`test/chaos/pull-requests.test.ts`) close the store at a kill and open it again from its file, as a restarted process does.
- **One test plays the same seeds on a file and in memory** and finds the same events and kills at the same points (`test/chaos/kills.test.ts`).
- **The house-yeast rule `trial-store-in-memory`** asks the same of a new chaos or property trial.

## Consequences
- The store's file edges on each platform (a file in WAL mode, its schema version, a connection closed so Windows lets its files go) are tested where they live: `SqliteEventStore on a file` in `test/unit/sqlite-event-store.test.ts`, on every leg; the real driver lock by `test/integration/driver-lock.test.ts`.
  The chaos tests' platform edge, as ADR 0134 counted it, is now the pull request chaos tests' store reopened from its file.
- A run that fails is shrunk and reported as before; the schedule and the seed do not depend on where the store lives.
- No Brewery is affected: this is Foedrum's own test harness.

## Alternatives considered
- **Keep the file and skip the migrations**, by copying a migrated empty database per trial: still a folder and files per trial, and a second path to keep in step with the migrations.
