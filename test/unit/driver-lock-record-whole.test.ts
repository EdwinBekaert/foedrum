// A holder file a driver records the counts in is replaced whole, never rewritten in place (#1758): a
// `foedrum status` that reads it while serve records never meets half of it. Real files in a folder of
// the test's own.

import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type DriverLock, driverRecordedCap, lockDriver } from '../../src/engine/driver-lock.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

describe('recording the counts in the holder file (#1758)', () => {
  let dir: TempDir;
  let taken: DriverLock | undefined;

  beforeEach(() => {
    dir = makeTempDir('driver-lock-whole');
    taken = lockDriver(join(dir.path, 'work'), {
      brewery: 'acme/brewery',
      owner: 'cellar',
      pid: 4242,
      waitMs: 0,
      concurrency: 2,
    });
  });
  afterEach(() => {
    taken?.release();
    dir.remove();
  });

  it('leaves no partial file beside the holder file, and the file holds the new counts', () => {
    taken?.record({ concurrency: 3, checkConcurrency: 1 });
    const drivers = join(dir.path, 'work', 'drivers');
    assert.deepStrictEqual(
      readdirSync(drivers).filter((name) => name.startsWith('cellar.holder')),
      ['cellar.holder.json'],
    );
    assert.equal(driverRecordedCap(join(dir.path, 'work'), 'cellar'), 1);
    assert.match(readFileSync(join(drivers, 'cellar.holder.json'), 'utf8'), /"concurrency":3/);
  });

  it('throws when it cannot replace the holder file, so the caller can say so', () => {
    const drivers = join(dir.path, 'work', 'drivers');
    // A folder where the partial file goes: writing it fails.
    mkdirSync(join(drivers, 'cellar.holder.json.tmp'));
    assert.throws(() => taken?.record({ concurrency: 3 }), Error);
    assert.match(readFileSync(join(drivers, 'cellar.holder.json'), 'utf8'), /"concurrency":2/);
  });
});
