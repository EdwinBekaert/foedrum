# 1529. No test runs the Flight's hidden tests, and the fairness proof is run by hand

Date: 2026-12-06 · Status: Accepted · Amends [0404](0404-the-flight-s-tasting-room-is-a-folder-of-orders-each-proved-by-its-hidden-tests.md) (the proof is no longer `test/integration/flight-orders.test.ts`, and CI no longer runs it)

## Context
ADR 0404 made the Flight's fairness proof an integration test: for every order in `tasting-room/orders/`, `test/integration/flight-orders.test.ts` ran its hidden tests with a real `node --test`, on the starting repository to fail and with the reference solution to pass, and CI ran it on all three systems.
The same file checked that the orders hold every kind of trap, which starts nothing.
#1419 aims at no test starting an external tool, node as a tool included.

## Decision
- **No test runs an order's hidden tests.** `test/integration/flight-orders.test.ts` is deleted.
- **The proof is run by hand** when an order is added or changed, as `tasting-room/README.md` says: the base with the hidden tests over it, and the base with the solution and then the hidden tests over it, each laid down under `.foedrum/tmp/` and run with `node --test` on the hidden tests' files.
  A pull request that adds or changes an order shows both runs and a break per test, as ADR 0404 asked.
- **The trap-kinds check moves to `test/unit/flight-orders.test.ts`**, reading the real orders with `tastingRoomOrders()` and starting no process.
- `scripts/flight-orders.ts` keeps `proofRuns` and `proofProblem`, the two runs of an order and the judging of their exit, with their unit tests on plain data.

## Consequences
- An order whose hidden tests pass on the base, or fail with the reference, is no longer found by `npm run test:integration` or by CI; only the hand run before its pull request finds it.
- No test starts `node` for the tasting room.

## Existing Brewery
Nothing by hand: no Brewery file, setting or behaviour changes.

## Alternatives considered
- **Keep the integration test:** it starts `node`, which #1419 takes out of every test.
- **Run the hidden tests in process:** they are `node:test` files of their own made-up repositories, and loading them into Foedrum's test process would mix their runs with its own.
