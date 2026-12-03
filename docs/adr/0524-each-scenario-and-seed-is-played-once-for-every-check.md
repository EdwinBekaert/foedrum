# 0524. Each scenario and seed is played once for every check

Date: 2026-12-03 · Status: Accepted

## Context
The property tests check invariants I1–I6 on generated engine scenarios ([architecture §9](../design/testing/property.md)).
Each invariant had a file of its own, and each file played the same scenarios: 15 of 40 moves in `npm run check`, 500 on CI's Linux leg, 1,000 at night, six times over.
In a full run on 2026-12-03 the six files took 25.6 s of CPU of the property layer's 53 s (#1358).
The chaos test of a failing batch read the whole event log again at every tick to count each batch's failing marks, so its cost grew with the square of the run: 18 % of the file.

## Decision
- **One play of each scenario checks every invariant**: `invariantsInScenarios` (`test/helpers/property.ts`) takes the invariants by name and plays each scenario once, at the first check, running every invariant's hooks on it in the order given; `test/property/invariants.test.ts` keeps one test per invariant, each of which checks its own invariant on that play.
  A broken invariant fails its own test with its name, its seed and its scenario shrunk against it alone; it is not checked again, and the others go on through every scenario.
  An invariant whose `atEnd` moves the engine on (I6's) goes last.
- **A check at every tick reads only the events since its last read**: the failing batch's chaos test counts each batch's marks as it reads the events, as it already checked them.
- **The house-yeast rule `one-play-many-checks`** asks the same of new property and chaos tests.

## Consequences
- The property layer plays each scenario for I1–I6 once where it played it six times, the same seeds checking the same invariants; a failure names the invariant and the seed that `FOEDRUM_SEED` replays, now in `test/property/invariants.test.ts`.
- The chaos tests that reach every case (`reach every … case` in `test/chaos/drivers.test.ts`, `state-branch.test.ts` and `worktrees.test.ts`) still play their own seeds.
  They play fixed seeds from 1 until every case is reached, so what they reach does not depend on `FOEDRUM_SEED`, while the tests that hold across kills play seeds from a random first one: the two do not play the same runs, and gathering the cases from the random seeds would make a case reached or not by chance.
- The end-to-end Nip test (`test/integration/nip.test.ts`) waits for no timer and loops to no limit: its 37 ticks sleep 3.9 s of serve's interval, and the rest of its time is the run's 494 git processes, which serve itself starts. Fewer of them is a change to serve, not to the test.
- No Brewery is affected: these are Foedrum's own tests.

## Alternatives considered
- **One test for all six invariants**: one name for six failures, and a broken I1 would hide whether I3 holds.
