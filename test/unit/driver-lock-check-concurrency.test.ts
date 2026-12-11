// The cap on check steps a driver records in its holder file, and the read of it `foedrum status`
// makes. Two locks in one process stand for two Foedrum processes, as in
// driver-lock.test.ts.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  type DriverLock,
  type DriverLockOptions,
  driverCheckConcurrency,
  lockDriver,
} from '../../src/engine/driver-lock.ts';
import { takeFileLock } from '../../src/platform/file-lock.ts';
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

  describe('when the serve lets go', () => {
    // A restart changes the lock's hands: the new serve takes the lock and writes its holder file
    // before the old one removes its own.
    const restartedBy = (holder: object): string => {
      writeFileSync(holderFile(), `${JSON.stringify(holder)}\n`);
      return readFileSync(holderFile(), 'utf8');
    };
    const sameStart = '2026-10-16T12:00:00.000Z';

    it('removes its own holder file', () => {
      lock({ ...cellar, checkConcurrency: 2 }).release();
      assert.throws(() => readFileSync(holderFile(), 'utf8'), { code: 'ENOENT' });
    });

    it('keeps the holder file of a serve of another process, started at the same time', () => {
      const old = lock({ ...cellar, checkConcurrency: 2 });
      const written = restartedBy({ pid: 5151, startedAt: sameStart, checkConcurrency: 4 });
      old.release();
      assert.equal(readFileSync(holderFile(), 'utf8'), written);
    });

    // The lock taker sees the moment the lock goes: what the holder file is then, and, as a restarted
    // serve does the moment it holds the lock, it writes its own.
    const observing = (then: () => void = () => {}) => {
      const seen: string[] = [];
      const takeLock: NonNullable<DriverLockOptions['takeLock']> = (path, waitMs) => {
        const taken = takeFileLock(path, waitMs);
        return taken === undefined
          ? undefined
          : {
              release: () => {
                seen.push(existsSync(holderFile()) ? 'holder file there' : 'holder file gone');
                taken.release();
                then();
              },
            };
      };
      return { seen, takeLock };
    };

    it('removes its holder file before it lets the lock go (#1753)', () => {
      const { seen, takeLock } = observing();
      lock({ ...cellar, checkConcurrency: 2, takeLock }).release();
      assert.deepStrictEqual(seen, ['holder file gone']);
    });

    it('keeps the holder file a restarted serve writes the moment it holds the lock (#1753)', () => {
      const written = `${JSON.stringify({ pid: 5151, startedAt: sameStart, checkConcurrency: 4 })}\n`;
      const { takeLock } = observing(() => writeFileSync(holderFile(), written));
      lock({ ...cellar, checkConcurrency: 2, takeLock }).release();
      const kept = existsSync(holderFile()) ? readFileSync(holderFile(), 'utf8') : undefined;
      assert.equal(kept, written);
    });

    it('keeps the holder file of a serve of the same process, started later', () => {
      const old = lock({ ...cellar, checkConcurrency: 2 });
      const written = restartedBy({
        pid: 4242,
        startedAt: '2026-10-16T12:05:00.000Z',
        checkConcurrency: 4,
      });
      old.release();
      assert.equal(readFileSync(holderFile(), 'utf8'), written);
    });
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
