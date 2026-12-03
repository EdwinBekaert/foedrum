# 0522. A driver reuses what it worked out from a state it reads again

Date: 2026-12-03 · Status: Accepted

## Context
Every pass of a driver asks each source of effects what each batch calls for, idle batches included (ADR 0072).
The status comment's source renders the whole comment to compare its digest with the latest revision's, and asks for the plan comment's address before it knows the batch's end was shown.
After a pass over a batch, the record of what its effects call for (ADR 0285) asks every source again, though the pass has just asked them about the same state.
In the 36 unit test files that drive the whole serve or brew loop, the sources' `due` and that record were 11–40 % of the CPU time: 22.5 % of `serve.test.ts`, of which the status comment's render was 15 % (#1356).
Each of those tests also parsed the test Brewery again: 4–8.5 % of the files.

The command log (`createCommandLog`, `src/engine/command-log.ts`, ADR 0044) keeps the state it folded and gives the same object back until an event is appended or a batch is forgotten; the fold never changes a state, it makes a new one.
No record said so before: this one records it, since the reuse below depends on it.

## Decision
- **The status comment's source works out each state's revision once per batch**, in a `WeakMap` keyed by the state object, so a state the driver reads again (a pass with no new event, the record after a pass) is not rendered again.
  The minute between edits (ADR 0072) reads the clock and the driver's own memory of its last edit, outside that map, at every call.
- **A batch whose end was shown renders nothing**, its plan comment's address included: the check comes before the render.
- **The record after a pass reuses the effects the pass found pending**, with the state it read them from, unless ending the batch's actions appended an event since; then it asks again.
- **The serve and brew test fixtures parse the test Brewery once per test file** (`workRootSetup`, `test/helpers/serve-brewery.ts`) and give each test its own work root and state worktree, the only parts of the setup that depend on it.
- **A unit test drives the serve or brew loop only when the loop is its subject**: a house-yeast rule of the test-design lens, `loop-drives-only-tests-of-the-loop`, for new tests. The existing loop tests stay: those of one rendering in `serve.test.ts` already call the function, and the rest test the wiring.

## Consequences
- The other sources still work out their effects at every pass; they were 6.5 % of `serve.test.ts`, and some keep state of their own beside the state they are given.
- An existing Brewery need do nothing: what a driver writes, and when, is unchanged; it renders less.
- Tests hold each part: a state read again is rendered once and a new state again, an ended batch asks for no plan comment, a revision held back within the minute is given once it is over, and a pass that finds nothing asks each source once.
