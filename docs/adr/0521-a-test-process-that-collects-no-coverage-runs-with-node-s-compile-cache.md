# 0521. A test process that collects no coverage runs with Node's compile cache

Date: 2026-12-03 · Status: Accepted · Amended by [1486](1486-the-test-preloads-and-wrappers-are-tested-in-process-without-a-node-child.md)

## Context
Every test process strips the TypeScript it loads and compiles each module again: a full run starts 528 of them.
In a median unit test file, loading modules is 50–60 % of its CPU time; loading serve's imports costs 3.0 s of CPU without a cache and about 1.2 s with Node's compile cache filled (#1355).
Nothing turned the cache on.

Node's compile cache keeps the compiled code of each module in a folder and reads it back in the next process.
Code read back from the cache gives V8 coverage with fewer branches: on `test/unit/batch-state.test.ts` the lines and functions stayed the same, but the branches went from 374 of 644 to 287 of 552, each module losing the block of its top level.
Node's documentation of `module.enableCompileCache` warns of the same.
`npm test`'s thresholds and the LCOV a check step reads would then change with the state of the cache.

## Decision
- **The two test preloads, `scripts/test-cpu-time.ts` and `scripts/lower-priority.ts`, turn the compile cache on in `.foedrum/compile-cache`** of the checkout (`scripts/compile-cache.ts`), so it reaches every test process that loads them: `npm run check`, `npm run test:integration` and a Brewery's `testFiles` line.
- **A process that collects coverage keeps it off**: `NODE_V8_COVERAGE` set and not empty, as `--experimental-test-coverage` sets it in the runner and in each test process. So `npm test`, `npm run check -- --all`, `npm run check -- --base` and `scripts/test-changed.ts` run as before.
- **The folder lies outside `.foedrum/tmp/`**, which `scripts/with-checkout-tmp.ts` and the worktree cleanup remove ([ADR 0389](0389-nothing-in-foedrum-tmp-is-kept-and-the-worktree-cleanup-clears-it.md)), so it outlives a run; git ignores all of `.foedrum/` but `house-yeast/`.
- **A checkout without the folder starts cold**: Node makes it, and a folder it cannot make leaves the cache off.

## Consequences
- In runs without coverage, a median unit test file takes about a third less CPU time (`batch-state.test.ts`: 1.86 s to 1.23 s, median of five, cache off and on in turn) and `serve.test.ts` about 8 % less (9.1 s to 8.4 s).
- CI's main run, `npm run check -- --all`, collects coverage and gains nothing, nor do the files it runs again alone ([ADR 0089](0089-a-file-over-the-test-budget-is-measured-again-alone.md)), which collect coverage when their run did; nor does a Brewery's `testChanged`, which writes LCOV. A Brewery's red proof through `testFiles` does gain.
- An existing Brewery need do nothing: the folder is git-ignored, Node makes it in each worktree that runs the tests, and where it cannot be made, as in a check sandbox that cannot write there, the tests run without the cache.
- Node keeps one folder per Node version in `.foedrum/compile-cache` and replaces a module's entry when its source changes; nothing removes the folder.
- An integration test holds both: the preloads run a test process with the cache in that folder, and coverage after a run that filled the cache equals coverage with the cache disabled.
