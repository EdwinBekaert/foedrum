# node --test TAP, recorded once

What `node --test --test-reporter=tap --test-reporter-destination=report.tap` wrote, run by hand once with Node v24.20.0 in a folder holding `add.test.mjs` and `add.mjs` as `test/unit/test-first-driver.test.ts` commits them ([ADR 0550](../../../docs/adr/0550-the-test-first-run-through-opendriver-is-a-unit-test-on-the-fakes.md)).
The recording's folder is written as `/work/app/`; the test puts the worktree's folder in its place.

- `load-error.tap`: the one test, and an `add.mjs` that does not export `add` (exit code 1).
- `stub-one.tap`: the one test, and a stub that throws `not implemented` (exit code 1).
- `stub-two.tap`: both tests, and the stub (exit code 1).
- `green.tap`: both tests, and the implementation (exit code 0).

`greet-*.tap` are what `node --test --test-reporter=tap --test-reporter-destination=stdout --test-reporter=tap --test-reporter-destination=greet.tap` wrote, run by hand once with Node v24.20.0 in a folder holding the Nip fixture's `greet.mjs` and `greet.test.mjs` (`test/helpers/nip-fixture.ts`) as `test/unit/nip-serve-run.test.ts` commits them ([ADR 0551](../../../docs/adr/0551-nip-test-ts-goes-and-the-demo-is-the-end-to-end-proof.md)); stdout and `greet.tap` were the same.

- `greet-one.tap`: the target's one test, and `greet.mjs` as main has it (exit code 0).
- `greet-red.tap`: the Gauger's second test too, which fails (exit code 1).
- `greet-forgets.tap`: both tests, and the Cellarman's first fix, which forgets the `!` (exit code 1).
- `greet-green.tap`: both tests, and the Cellarman's second fix (exit code 0).

`logs.tap` and `logs-and-load-error.tap` are what `node --test --test-reporter=tap --test-reporter-destination=report.tap <files>` wrote, run by hand once with Node v24.24.0 in a folder that held the files below under `test/`, for `test/unit/red-proof-load-errors.test.ts`.

- `logs.tap`: `logs.test.mjs`, which passes and logs the error it handled, and `red.test.mjs`, whose test fails on its assertion (exit code 1).
- `logs-and-load-error.tap`: `logs.test.mjs`, and `unloaded.test.mjs`, which imports a module that is not there (exit code 1).

```js
// test/logs.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

test('falls back on bad JSON', () => {
  let config;
  try {
    config = JSON.parse('{x');
  } catch (error) {
    console.error('ignoring bad config:', String(error));
    config = {};
  }
  assert.deepEqual(config, {});
});
```

```js
// test/red.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

test('adds two numbers', () => {
  assert.equal(0, 3);
});
```

```js
// test/unloaded.test.mjs
import { test } from 'node:test';
import { add } from './missing.mjs';

test('adds two numbers', () => {
  add(1, 2);
});
```

To record them again, write those files into a folder under `.foedrum/tmp/`, run the command there, and copy `report.tap` (or `greet.tap`) here with the folder replaced.
