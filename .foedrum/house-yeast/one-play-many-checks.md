---
{
  "id": "one-play-many-checks",
  "scope": {
    "globs": [
      "test/property/**/*.ts",
      "test/chaos/**/*.ts",
      "test/helpers/property.ts",
      "test/helpers/chaos*.ts"
    ],
    "lens": "test-design"
  },
  "kind": "semantic",
  "source": "#1358 on 2026-12-03: the six invariant files I1-I6 each played the same 15 scenarios of 40 moves (25.6 s of CPU of a full run), and a chaos check re-read the whole log with eventsAfter(0) at every tick, 18 % of its file",
  "because": "Playing one seed again for each check, or reading the whole log at every tick, costs much of a test run and tells nothing new.",
  "created": "2026-12-03",
  "status": "active"
}
---
A generated scenario or chaos seed is played once, and every check that reads it reads that one play (`invariantsInScenarios` for the invariants), unless the test needs other seeds; a check that runs at every move or tick reads only the events since its last read, never the whole log again.
