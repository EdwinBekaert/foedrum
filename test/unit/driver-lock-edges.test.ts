// What a driver records in its holder file leaves alone any holder file that is not its own (#1758):
// one removed, one broken, one of the same process that started at another time. Real files in a
// folder of the test's own.

import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type DriverLock, lockDriver } from '../../src/engine/driver-lock.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const startedAt = '2026-10-16T12:00:00.000Z';

describe('the holder file a driver records the counts in (#1758)', () => {
  let dir: TempDir;
  let taken: DriverLock | undefined;
  let holderFile: string;

  beforeEach(() => {
    dir = makeTempDir('driver-lock-edges');
    const workRoot = join(dir.path, 'work');
    taken = lockDriver(workRoot, {
      brewery: 'acme/brewery',
      owner: 'cellar',
      pid: 4242,
      now: () => new Date(startedAt),
      waitMs: 0,
      concurrency: 2,
    });
    holderFile = join(workRoot, 'drivers', 'cellar.holder.json');
  });
  afterEach(() => {
    taken?.release();
    dir.remove();
  });

  const record = (): void => taken?.record({ concurrency: 3 });

  it('brings back no holder file that was removed', () => {
    rmSync(holderFile);
    record();
    assert.throws(() => readFileSync(holderFile, 'utf8'), { code: 'ENOENT' });
  });

  it('writes over no holder file that does not read', () => {
    writeFileSync(holderFile, '{ "pid": ');
    record();
    assert.equal(readFileSync(holderFile, 'utf8'), '{ "pid": ');
  });

  it('writes over no holder file of the same process that started at another time', () => {
    const other = `${JSON.stringify({ pid: 4242, startedAt: '2026-10-16T13:00:00.000Z', concurrency: 4 })}\n`;
    writeFileSync(holderFile, other);
    record();
    assert.equal(readFileSync(holderFile, 'utf8'), other);
  });
});
