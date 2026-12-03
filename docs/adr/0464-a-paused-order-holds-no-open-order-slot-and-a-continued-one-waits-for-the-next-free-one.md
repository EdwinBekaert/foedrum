# 0464. A paused order holds no open-order slot, and a continued one waits for the next free one

Date: 2026-12-03 · Status: Accepted · Amends [0202](0202-pause-and-continue-hold-an-order-or-the-whole-brewery-at-its-next-convenient-point.md) (a pause frees its order's slot, a continue may wait for one), [0217](0217-a-recipe-s-concurrency-and-the-open-order-limit-hold-what-the-intake-starts.md) (what an open order is, and what holds a continued order's attempts), [0472](0472-foedrum-wind-down-holds-what-is-new-lets-what-brews-go-on-and-has-serve-stop-itself.md) (a continued order that waits for a slot does not brew)

## Context
The open-order limit counted every order with a batch Ordered, Brewing, Conditioning or Stuck, a paused one too: the pause is kept apart from the batch's lane, and nothing in the count read it. A person who wanted an order set aside while the intake served other issues could not free its slot, short of raising `openOrders`. On 2026-11-27 Brewery #36 waited and held its slot with `openOrders` at 3, and the limit was raised to 4.

## Decision
Decided with the maintainer on 2026-11-28: an order that waits for a person keeps its slot, so the person unblocks it before anything else starts; an order a person paused holds none.
- **A paused order holds no slot once nothing of it runs.** Its batches stay in their lanes and are listed as paused; the open orders (`openOrders`, `src/engine/limits.ts`) leave out an order that a person's pause holds, unless an attempt of it, its own or a sub-order's, has started and not ended. A pause that ends a running attempt at its next convenient point frees the slot when that attempt ends.
- **An order that waits for a person and is not paused keeps its slot:** Stuck, a brewer's question, a plan review, a first-step gate such as rack's `approval`. A sub-order counts with its order, paused or not.
- **A continued order waits for the next free slot.** The fold keeps, in `pauses.continued`, the orders a `continue` lifted the pause of while a batch of theirs brewed with nothing running, in the order they continued, and clears an order's entry when its pause comes again, when one of its attempts starts or when a new batch of it is ordered. `continue --all` adds each such order in the order its batches were ordered, after the orders that continued before. An order in that list takes a slot only while the orders that keep one without waiting leave one, in that order; the others wait. The list is read from the log, so after a restart the order that continued first still takes the next free slot.
- **What a wait holds:** a new order, as every order past the limit (`startTally`, which counts the continued orders that have their slot), and the attempts of the waiting order: the driver starts none of its batches until the slot is its, and gives the attempt a new deadline then, as it does for a batch it takes. A continued order's scheduled attempt has no deadline while it waits, as a paused batch's has none, and the supervisor expires none.
- **A pause of the whole Brewery** frees no slot for a claim: a paused Brewery claims nothing.
- **A wind-down does not wait for it:** a continued order that waits for a slot does not brew, so it does not keep serve going.
- `foedrum continue` says on its line that an order waits for a slot, and that pausing another order frees one; `foedrum status` says the same once per waiting order, in the order they continued, and counts only the orders that hold a slot in `open orders: n of m`.

## Consequences
- A pause now does what a person set it aside for: the intake serves other issues in its slot, and the order takes one again when it continues and one is free, before any new issue.
- A Stuck order that a person paused frees its slot, and takes none when it continues, since no attempt of it waits to start.
- A continued order whose slot is not yet its has no deadline running; the wait is a person's, as the pause was.
- Code: `openOrders`, `waitingOrders` and `startTally` in `src/engine/limits.ts`, `Pauses.continued` in `src/engine/fold.ts`, `driveBatch` in `src/engine/driver.ts`, `dueCommand` in `src/engine/supervisor.ts`, `brewingCount` in `src/engine/wind-down.ts`, the `continue` command in `src/cli/commands.ts`.
- By hand in an existing Brewery: nothing; a Brewery may lower `openOrders` again once pausing frees slots.
