# 1673. Only the demo's two tests start a real tool

Date: 2026-12-09 · Status: Accepted · Amends [0021](0021-unit-tests-spawn-no-processes.md) (integration tests per tool boundary, and the fixtures they keep current) and [0362](0362-the-canned-gh-answers-take-their-runner-and-the-cli-tests-that-start-nothing-are-unit-tests.md) (`cannedGhLogin(execProcess)` in an integration test: none is left to use it)

## Context
ADR 0021 kept a few integration tests per tool boundary: real git, npm, node or a shell, to prove each thin shell's commands work against the tool and that its recorded fixtures still match the tool's output.
#1419 set out to have no test start an external tool, since most of those files used the tool only as a stage for the engine, and the slowest of them failed green under a Brewery's load (#1371).
Its pieces moved every boundary to unit tests: the commands a shell builds, checked as the calls a fake runner or a recording `Spawner` records, and the tool's answers, recorded once from the real tool as fixtures.
On 2026-12-09, `test/integration/` holds two files, `demo.test.ts` and `demo-ladder.test.ts`, where #1425's base held 55 test files; no file under `test/helpers/` or `test/integration/` is left that nothing imports.
The default Gauger and Cellarman, who write the tests of a target repository's change, had no line on starting a tool, and a brewed change for #1419 added two integration tests that ran the real node only to check its report format (#1435).

## Decision
- **No tool boundary keeps an integration test.**
  Each is tested in a unit test on the commands its shell builds and the tool's recorded answers; [integration tests](../design/testing/integration.md) lists where each one is.
  A new boundary is tested the same way, with its answers recorded once and a README in its fixture folder that says how to record them again by hand.
- **The demo's two tests are the only tests that start a real tool.**
  `demo.test.ts` and `demo-ladder.test.ts` run `npm run demo` and `npm run demo -- ladder` as programs with real git, node and the check steps' own commands (inside the check sandbox outside native Windows), the one end-to-end proof ([ADR 0551](0551-nip-test-ts-goes-and-the-demo-is-the-end-to-end-proof.md), [ADR 0294](0294-npm-run-demo-ladder-walks-an-order-across-two-repositories.md)).
  `npm run test:integration` keeps running them in CI and the nightly run on every leg.
- **The default Gauger and Cellarman say it for a target repository.**
  `defaults/brewers/gauger.md` and `defaults/brewers/cellarman.md` say that a test starts no external tool (git, npm, a shell, gh, an agent CLI), that a thin shell over a tool is tested on the commands it builds and the tool's recorded answers, and that the repository's own rules win where they say otherwise.
- **The messages that met a process start point at the fakes.**
  The test-layer guard (`scripts/check-test-layers.ts`), the refusal of process starts in a test process (`scripts/refuse-process-starts.ts`) and the budget's advice (`scripts/test-budget-reporter.ts`) said to move such a test to `test/integration/`; they now say to use a fake runner or a recording `Spawner` on recorded tool answers.
- The test-layer guard of `npm run check` stays as it is: it still refuses a file under `test/integration/` or `test/helpers/` that can start the real `gh` ([ADR 0086](0086-the-test-layer-guard-refuses-integration-tests-that-can-start-the-real-gh.md)).

## Consequences
- ADR 0021's consequence that the integration tests catch a fixture gone stale no longer holds: no test notices when a tool changes its output.
  A fixture is recorded again by hand, as its folder's README or the fixture file itself says, when a tool's new version is taken up; checking that on a new version is later work (#1419's notes on Node's TAP and on a new Claude Code version).
- A tool's own behaviour with what Foedrum hands it (git honouring an option, claude applying a rule, Windows honouring a Job Object) runs in no test but the demo's; each record that moved a boundary says which.
- `npm run test:integration` runs two files: on the push runs to `main`, 177 s on Linux, 281 s on Windows and 237 s on macOS at #1425's base (`e2f0f8581`), and 71 s, 91 s and 78 s at `2d1c7548b`.
- A Brewery's Gauger and Cellarman now write a repository's tests without starting a tool unless its own rules say to.

## Existing Brewery
Nothing by hand for a Brewery that uses the default Gauger and Cellarman: they read the new lines from `defaults/` once the Brewery runs this version.
A Brewery with its own `brewers/gauger.md` or `brewers/cellarman.md` keeps its own prompt, and copies the line when it wants it.

## Alternatives considered
- **Keep one integration test per boundary to catch a stale fixture:** it is the cost #1419 removed (real tools, minutes per leg, flaky under load), and the demo already runs git and node end to end.
- **A scheduled job that records every fixture again and fails on a difference:** recording needs each tool's setup per boundary, and no stale fixture has been seen yet; it waits for a failure that calls for it.
