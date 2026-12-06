# 1528. npm test's reporters are tested on recorded node:test events, and their real-runner tests go

Date: 2026-12-06 · Status: Accepted · Amends [0036](0036-test-budget-in-cpu-time.md) (the integration test that runs the reporters and the preload under the real runner) and [1486](1486-the-test-preloads-and-wrappers-are-tested-in-process-without-a-node-child.md) (`test/integration/test-budget-reporter.test.ts` left running npm test's preload)

## Context
`test/integration/test-budget-reporter.test.ts` started `node --test` with npm test's preload (`scripts/test-cpu-time.ts`) and reporters on `test/fixtures/test-budget/sample.test.ts`, as ADR 0036 decided, to check that the runner passes each test process's CPU time on with its file, that spec hides it, and that a file over the budget is run again alone and fails the run (ADR 0089).
`test/integration/test-outcomes-reporter.test.ts` started `node --test` with the outcomes reporter (`scripts/test-outcomes-reporter.ts`) on files it wrote, to check that the runner still emits what that reporter's unit tests write by hand: the file on every event, suites marked as suites, nesting per file, a suite whose `after` hook throws failed as `hookFailed`, and a file that fails to load as a failed test named after the file.
Each started node as a tool; #1419 aims at no test doing so.

## Decision
- **The runner's events are recorded once, from real runs**, into `test/fixtures/node-test-events/`: one JSON line per event the reporters were sent, and the TAP of the preloaded run, which is what a run alone prints.
  Its `README.md` gives the Node version, the commands, the files run and how to record again; `record-reporter.ts` beside it writes the events.
- **Unit tests replay them** through `test/helpers/node-test-events.ts`: `test/unit/test-budget-reporter.test.ts` feeds the preloaded run to npm test's budget reporter in CI and to `scripts/spec-reporter.ts`, with its runs alone answered by the recorded TAP through `remeasureAlone`; `test/unit/test-outcomes-reporter.test.ts` feeds the two outcome runs to the outcomes reporter.
  Each assertion of the two files is held there; the pull request lists where.
- The two integration files and `test/fixtures/test-budget/` are deleted.

## Consequences
- No test of npm test's reporters or its preload starts node; the preload's parts stay tested in process (ADR 1486).
- When Node changes the events it sends, no test fails on its own: recording again by hand shows it, as for `node --test`'s TAP ([0550](0550-the-test-first-run-through-opendriver-is-a-unit-test-on-the-fakes.md)) and the recorded git output ([0554](0554-base-merge-test-ts-goes-and-the-merge-is-tested-on-the-fakes-and-recorded-git-output.md)).
  `npm test` itself still runs the preload and the reporters on every run, so a runner that stops passing the CPU time on shows as files held to their wall time.
- The spec output is checked for the first time in a unit test: spec's own lines come from node's spec reporter, and the test reads only the passing test's mark and the summary's names.

## Existing Brewery
Nothing by hand: no Brewery file, setting or behaviour changes.

## Alternatives considered
- **Keep the outcomes test only, since the mutation check reads its output:** it would still start node, and the recording holds the same runner facts.
- **Hand-write the events in the unit tests, as before:** they would check the reporters against what the tests assume, not what the runner sends; the recording is what the deleted files checked.
