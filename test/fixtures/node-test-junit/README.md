# node --test JUnit XML, recorded once

`report.xml` is what Node v24.24.0 wrote on Linux, run by hand once:

```bash
node --test --test-reporter=junit --test-reporter-destination=test/fixtures/node-test-junit/report.xml .foedrum/tmp/611/node/add.test.mjs
```

After the run, the test file's folder was written as `/work/app/test/`, and the machine's name in `hostname` as `host`; a test puts its worktree's folder in place of `/work/app`.

To record it again, write the file below to `.foedrum/tmp/611/node/add.test.mjs` and run the command above.

```js
import assert from 'node:assert/strict';
import { describe, it, test } from 'node:test';

test('fails an assert', () => {
  assert.equal(0, 3);
});

test('throws an error that reads as a failed assert', () => {
  throw new Error('assert failed');
});

test('throws an error that reads as a compared assert', () => {
  throw new Error('assert 1 == 2');
});

test('throws an error that reads as an xunit assert', () => {
  throw new Error('Assert.Equal() Failure');
});

test('throws an error that quotes the assertion code', () => {
  throw new Error("code: 'ERR_ASSERTION'");
});

test('throws an error that quotes the assertion code on a line of its own', () => {
  throw new Error("the sum broke\n  code: 'ERR_ASSERTION'\n}");
});

test('throws an error whose cause is an assertion error', () => {
  try {
    assert.equal(0, 3);
  } catch (cause) {
    throw new Error('no sum', { cause });
  }
});

describe('arithmetic', () => {
  describe('addition', () => {
    it('works', () => {
      assert.equal(1 + 2, 3);
    });
  });
  describe('clamping', () => {
    it('works', () => {
      assert.equal(Math.min(12, 10), 10);
    });
  });
});
```

`posing.xml` was recorded the same way, with the same Node, from a test file of its own whose message prints a line that looks like a stack line with a property block, and the assertion code below it:

```bash
node --test --test-reporter=junit --test-reporter-destination=test/fixtures/node-test-junit/posing.xml .foedrum/tmp/611/node/posing.test.mjs
```

```js
import assert from 'node:assert/strict';
import { test } from 'node:test';

const message = "the sum broke\n    at add {\n  code: 'ERR_ASSERTION'";

test('throws an error whose message poses as the assertion code', () => {
  throw new Error(message);
});

test('fails an assert with the posing message', () => {
  assert.fail(message);
});
```

`blank-lines.xml` was recorded the same way, with the same Node, from a thrown error whose message starts with blank lines, which node's `message` attribute drops and the testcase's `failure` attribute keeps:

```bash
node --test --test-reporter=junit --test-reporter-destination=test/fixtures/node-test-junit/blank-lines.xml .foedrum/tmp/611/node/blank.test.mjs
```

```js
import { test } from 'node:test';

test('throws an error whose message starts with blank lines', () => {
  throw new Error("\n\n    at add {\n  code: 'ERR_ASSERTION'");
});
```

`cause-lines.xml` was recorded the same way, with the same Node, from a thrown message that prints a line that looks like the wrapper's `cause:`, and from an error whose assertion code is the last property node prints, so no comma follows it:

```bash
node --test --test-reporter=junit --test-reporter-destination=test/fixtures/node-test-junit/cause-lines.xml .foedrum/tmp/2277/node/cause.test.mjs
```

```js
import { test } from 'node:test';

test('throws an error whose message poses as a cause with the assertion code', () => {
  throw new Error("the sum broke\n  cause: none\n    at add {\n  code: 'ERR_ASSERTION'");
});

test('throws an error whose assertion code is the last property printed', () => {
  throw Object.assign(new Error('the sum broke'), { code: 'ERR_ASSERTION' });
});
```

`unloaded.xml` and `loaded.xml` are what Node v24.24.0 wrote for files that failed as a whole, run by hand once in a folder holding the three files below, written as `/work/app/` afterwards: `test/unloaded.test.mjs`, which never loads, so node reports the file and none of its tests; `test/loaded.test.mjs`, whose test passed before the file ended with exit code 3; and `test/thrown.test.mjs`, whose test throws the text node gives a failed file.

```bash
node --test --test-reporter=junit --test-reporter-destination=unloaded.xml test/unloaded.test.mjs
```

```bash
node --test --test-reporter=junit --test-reporter-destination=loaded.xml test/loaded.test.mjs test/thrown.test.mjs
```

```js
// test/unloaded.test.mjs
import { test } from 'node:test';
import { add } from './missing.mjs';

test('adds two numbers', () => {
  add(1, 2);
});
```

```js
// test/loaded.test.mjs
import { test } from 'node:test';

test('passes before its file fails', () => {});

process.on('exit', () => {
  process.exitCode = 3;
});
```

```js
// test/thrown.test.mjs
import { test } from 'node:test';

test('throws the text of a failed file', () => {
  throw 'test failed';
});
```
