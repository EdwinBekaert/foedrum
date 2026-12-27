# Property tests

**Property tests** on the engine: generated sequences must keep invariants I1–I6.

A seeded generator (`test/helpers/event-sequences.ts`, no dependency) writes two things:
- event sequences for the fold;
- engine scenarios for the invariants: commands chosen from the folded state, supervisor ticks that move a controllable clock, and what the fake brewer runner does in each attempt (hangs, lost attempts, stalls, denial storms).

In both, some attempts start with a session that has no id yet, as for an agent that picks its own, and a later `attempt.session` event may record it ([ADR 1600f](../../adr/1600f-an-agent-that-picks-its-own-session-id-gets-it-recorded-after-the-start.md)).

A scenario runs through `decide`, the guard, the fold, the supervisor and the fake runner on an in-memory store (`test/helpers/simulation.ts`).
Each scenario is played once and checks I1–I6 on that play, with one test per invariant in `test/property/invariants.test.ts` (`invariantsInScenarios`, [ADR 0524](../../adr/0524-each-scenario-and-seed-is-played-once-for-every-check.md)).

```mermaid
flowchart LR
  S["A fresh seed"] --> G["The generator"]
  G --> C["A scenario: commands, ticks, attempts"]
  C --> E["decide, guard, fold, supervisor, fake runner"]
  E --> I{"I1–I6 hold?"}
  I -->|"yes: next seed"| S
  I -->|"no"| K["Shrink: fewer moves, simpler attempts"]
  K --> R["Report the invariant, seed, moves and events"]
  R -->|"FOEDRUM_SEED replays it"| G
```

Each run starts from a fresh seed.
A failure is shrunk to fewer moves and simpler attempts and reported with the invariant it broke, its seed, moves and events; the other invariants are still checked on every scenario.
Setting the environment variable `FOEDRUM_SEED` to that seed replays it, in a POSIX shell (Git Bash on Windows) or in PowerShell:

```
FOEDRUM_SEED=<seed> node --test test/property/invariants.test.ts
$env:FOEDRUM_SEED = <seed>; node --test test/property/invariants.test.ts; Remove-Item Env:FOEDRUM_SEED
```

`FOEDRUM_RUNS` sets how many seeds each property runs (ADR 0134):
- few in `npm run check`, to stay within the per-file budget;
- 500 on CI's Linux leg per pull request;
- 1,000 on every leg in the nightly run.
