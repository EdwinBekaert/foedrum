# 0472. `foedrum wind-down` holds what is new, lets what brews go on, and has serve stop itself

Date: 2026-12-02 · Status: Accepted · Amends [0202](0202-pause-and-continue-hold-an-order-or-the-whole-brewery-at-its-next-convenient-point.md) (a hold of the intake that leaves the running batches alone), [0063](0063-foedrum-serve-its-configuration-and-wiring.md) (serve may stop by itself), [0219](0219-a-failing-check-on-an-open-pull-request-sends-its-batch-back-to-a-fix-step.md) (a wind-down holds the fix round), [0068](0068-the-intake-in-foedrum-serve-brewery-orders-and-routing-by-label.md) (a wind-down holds the intake's routing), [0032](0032-routing-deadline-for-ordered-batches.md) (a wind-down holds an Ordered batch's routing deadline) · Amended by [0464](0464-a-paused-order-holds-no-open-order-slot-and-a-continued-one-waits-for-the-next-free-one.md)

## Context
To end a day of brewing without losing the work of the running batches, a person had nothing to type.
`foedrum pause --all` holds the running batches too, and Ctrl+C on serve stops every running attempt, whose end is not recorded and which runs again from scratch on the next start (ADR 0033, ADR 0063).
On 2026-11-26 the maintainer removed `foedrum:brew` from every unclaimed issue by hand to end the day, and had to add it back the next morning.

## Decision
- `foedrum wind-down` records `wind_down.started` with who and from where, and the fold keeps it as `state.windDown`. A second wind-down while one is in force is refused.
- While it is in force the intake claims no issue, orders no Brewery issue, starts no sub-order a release frees, and routes no Ordered batch (`pause --all` still routes); the engine's `order` of a new batch is refused. A pass still records pull request ends, checks and releases.
- A batch that brews is not held: `pauseOf` does not read it, so each goes on through its steps until it is on tap, Stuck or done, and a person's commands on a batch work as before. A batch that comes to wait for a person stays there.
- An on-tap batch's fix round (`fixHeld`) waits for the next serve, so a failing check during a wind-down starts none.
- Serve checks after each tick: when the Brewery winds down and no batch brews, it records `wind_down.ended`, stops, and its last line says it stopped because nothing brews. Ctrl+C still stops at once and ends nothing.
- A batch brews when it is in the brewing lane and no person's pause holds it, or its attempt has started: a paused batch with no attempt started waits for a person's `continue` and does not keep serve going.
- A pass that began before the wind-down reads it again before it routes, so it routes nothing a wind-down came to while the pass waited for the tick.
- A wind-down in the store when a serve opens it, or one the state branch's catch-up brings in, was left by a serve that ended another way: that serve records `wind_down.ended` once the state branch has caught the store up, before the setup that takes long, and takes orders as usual. A wind-down typed after the store opened is this serve's, since serve holds its lock by then, however long the state branch takes: its event comes after the store's last at open and, after a restore, after the events the restore brought in.
- A typed wind-down is refused with why unless serve's own lock (`drivers/cellar.lock`) is held: `driverRuns` takes an owner, since it is true for an interactive brew too, which ends no wind-down.
- `foedrum status`'s first line and serve's live line say `winding down: n batches still brewing, nothing new starts; serve stops when none brews`.

## Consequences
- An Ordered batch the wind-down holds waits for the wind-down's end: the supervisor sends no `unrouted` for it while `state.windDown` is set, since nothing routes it. The wait has an end: an Ordered batch does not brew, so serve stops once the batches that brew are on tap, Stuck or done. Its `routeBy` then counts as it does after any serve stop, at the next serve.
- A pass that walks its queue claims no target issue once a wind-down came during its walk, since the claim writes on the code host and the order after it would be refused. A fix round or a rerun that `decide` refuses for the wind-down says it is for the next serve, and a pause that holds the batch too is said first.
- A batch on tap whose checks fail keeps its pull request failing until the next serve sends its fix round.
- Code: `src/engine/wind-down.ts`, `windDown` in `src/engine/fold.ts`, the commands in `src/engine/decide.ts`, `work` in `src/engine/intake.ts`, `fixHeld` in `src/engine/pull-request-fix.ts`, `runServe` in `src/cli/serve.ts`, the live line in `src/cli/live-line.ts`.
- By hand in an existing Brewery: nothing; the two events are new, and no file or setting is read differently.
