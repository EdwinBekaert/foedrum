# 1486. The test preloads and wrappers are tested in process, without a node child

Date: 2026-12-05 · Status: Accepted · Amends [0038](0038-npm-test-processes-refuse-process-starts.md) (no integration test runs fixtures under the preload), [0399](0399-ci-runs-the-tests-against-the-installed-claude-with-a-claude-pinned-in-a-lockfile-of-its-own.md) (`below-normal-priority.test.ts` it names is gone), [0413](0413-brett-s-scratch-tree-runs-start-below-normal-priority.md) (no integration test reads the priority of the program a command line starts) and [0521](0521-a-test-process-that-collects-no-coverage-runs-with-node-s-compile-cache.md) (no integration test runs the preloads' cache or compares coverage with and without it) · Amended by [1528](1528-npm-test-s-reporters-are-tested-on-recorded-node-test-events.md)

## Context
Five integration files started a real `node` child to check what Foedrum's test preloads and wrappers set, 14 tests in all:
`test/integration/below-normal-checks.test.ts` (2) started a command line with `belowNormal` through `execProcess` and read the priority of the node its shell started, as ADR 0413 said one would;
`test/integration/below-normal-priority.test.ts` (2) read the priority of a node under each preload and of a node it started, which ADR 0399 names;
`test/integration/refuse-process-starts.test.ts` (5) ran fixtures under `node --test` with and without npm test's preload, as ADR 0038 said one would;
`test/integration/compile-cache.test.ts` (4) ran fixtures under each preload and compared their coverage with and without a filled cache, as ADR 0521 said one would;
`test/integration/with-checkout-tmp.test.ts` (1) ran `scripts/with-checkout-tmp.ts` on a node that wrote to `os.tmpdir()`.
#1419 aims at no test starting an external tool, node as a tool included; what a tool itself does is not Foedrum's to test.

## Decision
- **What the preloads and the wrapper do is in functions they export, which unit tests run on fakes.**
  `scripts/test-preloads.ts` holds `testProcessPreload` (npm test's) and `priorityPreload` (`npm run test:integration`'s and the coverage runs'), with node's priority, compile cache, `child_process` module object, `syncBuiltinESMExports`, `after` and `cpuUsage` injected; `scripts/test-cpu-time.ts` and `scripts/lower-priority.ts` only call them with node's own.
  `scripts/with-checkout-tmp.ts` exports `makeCheckoutTmpDir`, the run's folder under `.foedrum/tmp/tests/`, and `runInherited`, the run through an injected `spawn`.
  `src/platform/processes.ts` exports `startCommand`, what the real spawner starts for a command: on Windows the Job Object's helper, which creates the program below normal when asked, elsewhere `nice -n 10` when asked.
- `test/unit/test-preloads.test.ts`, `test/unit/with-checkout-tmp.test.ts` and `test/unit/platform-processes.test.ts` hold them; the decisions below them were already held by `test/unit/below-normal-priority.test.ts`, `compile-cache.test.ts`, `refuse-process-starts.test.ts`, `with-checkout-tmp.test.ts`, `platform-processes.test.ts` and `platform-job-object.test.ts` (the pull request lists each check with where it is held).
- The five files and the fixtures only they ran (`test/fixtures/process-starts/`, `test/fixtures/compile-cache/`) are deleted.

## Consequences
- Fourteen tests that started node go; no test of the priority lowering, the compile cache, the refusal of process starts, the wrapper or the spawner's priority starts a process now. `test/integration/test-budget-reporter.test.ts` still runs npm test's preload under the real runner, for the CPU time report ([0036](0036-test-budget-in-cpu-time.md)), which this change leaves alone.
- What only a real child showed is no longer run by any test, each node's or the operating system's behaviour under a call the unit tests check Foedrum makes: that a child inherits its parent's priority, and that `nice` and `BELOW_NORMAL_PRIORITY_CLASS` lower it; that `syncBuiltinESMExports` makes named, namespace and dynamic imports of `node:child_process` see the replaced functions (ADR 0038 verified it on Node 24.20); that V8 reports the same coverage after a run that filled the compile cache, which is why a process that collects coverage keeps it off (ADR 0521); and that `os.tmpdir()` reads `TEMP`, `TMP` and `TMPDIR`.
- The two preload files, the wrapper's `import.meta.main` block and the real spawner's call to `startCommand` are the last lines, which pass node's own functions or the options as they came, and run in every `npm test`, `npm run check` and `npm run test:integration`.

## Existing Brewery
Nothing by hand: no Brewery file, setting or behaviour changes.

## Alternatives considered
- **Keep the tests that read a real child's priority or run a fixture under the preload:** they check node's and the operating system's behaviour, which a new Node version may change, but which Foedrum cannot change; #1419 leaves that to a check on a new Node version, as its comments say of `node --test`'s output.
- **Import the preloads in a unit test and read this process's priority, cache folder or `child_process`:** npm test's preload already set them in every unit test process, so such a test passes whatever the preload does.
