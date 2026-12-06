# node --test reporter events, recorded once

The events `node --test` sent its reporters, one JSON line each, as `record-reporter.ts` writes them, for the unit tests of npm test's reporters ([ADR 1528](../../../docs/adr/1528-npm-test-s-reporters-are-tested-on-recorded-node-test-events.md), `test/helpers/node-test-events.ts`).
Run by hand once with Node v24.20.0 on Windows, from the worktree's root, on files written into `.foedrum/tmp/node-test-events/`.
`record-reporter.ts` writes an error as its `name`, `message`, `code`, `failureType` and `cause`, every path with `/`, and that folder as a run in `/work/app/` would name it: `/work/app/a.test.ts` for its absolute paths, `a.test.ts` for the relative ones; the test puts its own folder in place of `/work/app/`.

- `outcomes.jsonl`: `a.test.ts` and `b.test.ts` below (exit code 1).
- `hook-failed.jsonl`: `c.test.ts` below (exit code 1).
- `cpu-time.jsonl` and `cpu-time.tap`: `sample.test.ts` below under npm test's preload, with the TAP reporter as a second reporter, as a run alone (`remeasureAlone`) prints it (exit code 0).

The commands, from the root, for the three:

```
node --test --test-reporter=./test/fixtures/node-test-events/record-reporter.ts --test-reporter-destination=test/fixtures/node-test-events/outcomes.jsonl .foedrum/tmp/node-test-events/a.test.ts .foedrum/tmp/node-test-events/b.test.ts
node --test --test-reporter=./test/fixtures/node-test-events/record-reporter.ts --test-reporter-destination=test/fixtures/node-test-events/hook-failed.jsonl .foedrum/tmp/node-test-events/c.test.ts
node --test --import ./scripts/test-cpu-time.ts --test-reporter=./test/fixtures/node-test-events/record-reporter.ts --test-reporter-destination=test/fixtures/node-test-events/cpu-time.jsonl --test-reporter=tap --test-reporter-destination=test/fixtures/node-test-events/cpu-time.tap .foedrum/tmp/node-test-events/sample.test.ts
```

`a.test.ts`:

```ts
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
describe('suite', () => {
  describe('inner', () => {
    it('passes', () => {});
    it('fails', () => assert.fail('planted'));
  });
  it.skip('skipped', () => {});
  it.todo('todo');
});
it('top level', () => {});
```

`b.test.ts`, which fails to load:

```ts
throw new Error('fails to load');
```

`c.test.ts`, whose suite's `after` hook throws:

```ts
import { after, describe, it } from 'node:test';
describe('cleanup', () => {
  after(() => { throw new Error('cleanup failed'); });
  it('passes', () => {});
});
```

`sample.test.ts`:

```ts
import assert from 'node:assert/strict';
import { before, it } from 'node:test';

before(() => {});

it('passes', () => {
  assert.equal(1 + 1, 2);
});
```

To record them again, write those files into `.foedrum/tmp/node-test-events/` and run the commands above. The unit tests read the readings and times recorded here (`cpu-time.jsonl`'s 327 ms of CPU time and 33.7 ms of wall time), so they change with a new recording.
