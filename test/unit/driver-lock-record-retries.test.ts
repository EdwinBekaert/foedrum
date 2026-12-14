// A holder file a scanner or indexer keeps open fails the rename of the counts over it for a moment on
// Windows (#1758): the driver records them through the retrying replace, so one such failure loses none.

import assert from 'node:assert/strict';
import { readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type DriverLock, lockDriver } from '../../src/engine/driver-lock.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

describe('recording the counts while the holder file is busy (#1758)', () => {
  let dir: TempDir;
  let taken: DriverLock | undefined;
  const calls: string[] = [];

  beforeEach(() => {
    dir = makeTempDir('driver-lock-retries');
    calls.length = 0;
  });
  afterEach(() => {
    taken?.release();
    dir.remove();
  });

  const lockWith = (failures: string[]): DriverLock =>
    lockDriver(join(dir.path, 'work'), {
      brewery: 'acme/brewery',
      owner: 'cellar',
      pid: 4242,
      waitMs: 0,
      concurrency: 2,
      rename: (from, to) => {
        calls.push(to);
        const code = failures.shift();
        if (code !== undefined) throw Object.assign(new Error(code), { code });
        renameSync(from, to);
      },
    });

  it('records the counts after one EBUSY', () => {
    taken = lockWith(['EBUSY']);
    taken.record({ concurrency: 3 });
    assert.equal(calls.length, 2);
    const file = join(dir.path, 'work', 'drivers', 'cellar.holder.json');
    assert.match(readFileSync(file, 'utf8'), /"concurrency":3/);
  });

  it('throws for an error that is no busy file', () => {
    taken = lockWith(['ENOSPC']);
    assert.throws(() => taken?.record({ concurrency: 3 }), /ENOSPC/);
    assert.equal(calls.length, 1);
  });
});
