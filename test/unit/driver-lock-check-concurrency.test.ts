// The cap on check steps a driver records in its holder file, and the read of it `foedrum status`
// makes (ADR 1399). Two locks in one process stand for two Foedrum processes, as in
// driver-lock.test.ts.

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  type DriverLock,
  type DriverLockOptions,
  driverCheckConcurrency,
  lockDriver,
} from '../../src/engine/driver-lock.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const cellar: DriverLockOptions = {
  brewery: 'acme/brewery',
  owner: 'cellar',
  pid: 4242,
  now: () => new Date('2026-10-16T12:00:00.000Z'),
  waitMs: 0,
};

describe('the cap on check steps in a driver holder file (ADR 1399)', () => {
  let dir: TempDir;
  let workRoot: string;
  let locks: DriverLock[];
  const lock = (options: DriverLockOptions): DriverLock => {
    const taken = lockDriver(workRoot, options);
    locks.push(taken);
    return taken;
  };
  const holderFile = (owner = 'cellar'): string =>
    join(workRoot, 'drivers', `${owner}.holder.json`);

  beforeEach(() => {
    dir = makeTempDir('driver-lock-cap');
    workRoot = join(dir.path, 'work');
    locks = [];
  });
  afterEach(() => {
    for (const taken of locks) taken.release();
    dir.remove();
  });

  it('records the cap in the holder file beside the process and its start', () => {
    lock({ ...cellar, checkConcurrency: 4 });
    assert.deepStrictEqual(JSON.parse(readFileSync(holderFile(), 'utf8')), {
      pid: 4242,
      startedAt: '2026-10-16T12:00:00.000Z',
      checkConcurrency: 4,
    });
  });

  it('reads the cap of the driver that runs', () => {
    lock({ ...cellar, checkConcurrency: 4 });
    assert.equal(driverCheckConcurrency(workRoot, 'cellar'), 4);
  });

  it("reads the cap of the owner it is asked for, not another driver's", () => {
    lock({ ...cellar, checkConcurrency: 4 });
    lock({ ...cellar, owner: 'session-7', pid: 5151, checkConcurrency: 2 });
    assert.equal(driverCheckConcurrency(workRoot, 'session-7'), 2);
    assert.equal(driverCheckConcurrency(workRoot, 'cellar'), 4);
  });

  it('reads none for a driver that set no cap', () => {
    lock(cellar);
    assert.equal(driverCheckConcurrency(workRoot, 'cellar'), undefined);
  });

  it('reads none once the driver stopped, though its holder file stays', () => {
    const taken = lock({ ...cellar, checkConcurrency: 4 });
    taken.release();
    // A process that died leaves its holder file behind; only its lock is gone.
    writeFileSync(
      holderFile(),
      `${JSON.stringify({ pid: 4242, startedAt: '2026-10-16T12:00:00.000Z', checkConcurrency: 4 })}\n`,
    );
    assert.equal(driverCheckConcurrency(workRoot, 'cellar'), undefined);
  });

  it('reads none when no driver ever ran in the work root', () => {
    assert.equal(driverCheckConcurrency(workRoot, 'cellar'), undefined);
  });

  it('reads none when the holder file of a running driver cannot be read', () => {
    lock({ ...cellar, checkConcurrency: 4 });
    mkdirSync(join(workRoot, 'drivers'), { recursive: true });
    writeFileSync(holderFile(), '{"pid":4242,"checkConcurrency":"four"}');
    assert.equal(driverCheckConcurrency(workRoot, 'cellar'), undefined);
  });

  it('reads none when the running driver has no holder file', () => {
    lock({ ...cellar, checkConcurrency: 4 });
    rmSync(holderFile());
    assert.equal(driverCheckConcurrency(workRoot, 'cellar'), undefined);
  });

  it('throws when the holder file of a running driver cannot be read for another reason than being missing', () => {
    lock({ ...cellar, checkConcurrency: 4 });
    rmSync(holderFile());
    mkdirSync(holderFile());
    assert.throws(() => driverCheckConcurrency(workRoot, 'cellar'), { code: 'EISDIR' });
  });
});
