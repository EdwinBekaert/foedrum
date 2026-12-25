# vitest JUnit XML, recorded once

`report.xml` is what vitest 5.1.2 wrote in a container of `node:24` (Node 24.24.0), run by hand once:

```bash
npx vitest run --reporter=junit --outputFile=report.xml
```

After the run, the machine's name in `hostname` was replaced by `host`. Line endings and a byte order mark may differ from what the run wrote; the rest is as written.

To record it again, write the two files below as `package.json` and `calc.test.js` into an empty folder, install, and run the command above in it.

```json
{ "name": "calc", "private": true, "type": "module", "devDependencies": { "vitest": "5.1.2" } }
```

```js
import { expect, test } from 'vitest';

test('adds', () => {
  expect(2 + 2).toBe(4);
});

test('failed assert', () => {
  expect(2 + 2).toBe(5);
});

test('thrown exception', () => {
  throw new Error('boom');
});
```
