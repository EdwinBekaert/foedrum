// What serve hands its driver lock for `foedrum status` (ADR 1399): the cap on check steps it
// read at its start, which the holder file records. An in-memory store and a fake lock; no process
// starts (ADR 0021).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import type { DriverLockOptions } from '../../src/engine/driver-lock.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';

describe('runServe: the cap it records in its lock (ADR 1399)', () => {
  const f = serveFixture();

  const lockedWith = async (checkConcurrency: number | undefined): Promise<DriverLockOptions> => {
    const taken: DriverLockOptions[] = [];
    const code = await runServe(
      { ...f.setup, ...(checkConcurrency === undefined ? {} : { checkConcurrency }) },
      f.shell({
        lock: (_workRoot, options) => {
          taken.push(options);
          return f.lock;
        },
      }),
    );
    assert.equal(code, 0);
    assert.equal(taken.length, 1);
    return taken[0] as DriverLockOptions;
  };

  it('names the cap the Brewery sets', async () => {
    assert.equal((await lockedWith(3)).checkConcurrency, 3);
  });

  it('names none when the Brewery sets no cap', async () => {
    const options = await lockedWith(undefined);
    assert.equal(options.owner, 'cellar');
    assert.equal('checkConcurrency' in options, false);
  });
});
