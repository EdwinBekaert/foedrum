// The driver lock and the work root's Brewery marker (ADR 0037). Two locks in one process stand
// for two Foedrum processes: SQLite keeps the locks of its connections apart within a process as
// between processes. A worker thread stands for a process that holds the lock while this one
// waits for it, or that ends without releasing it (ADR 1527); that the operating system frees the
// lock of a process that died is SQLite's and no test's.

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import {
  type DriverLock,
  type DriverLockOptions,
  DriverRunningError,
  driverRuns,
  lockDriver,
  OtherBreweryError,
} from '../../src/engine/driver-lock.ts';
import { hangGuardMs } from '../helpers/load.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const startedAt = new Date('2026-10-16T12:00:00.000Z');
const cellar: DriverLockOptions = {
  brewery: 'acme/brewery',
  owner: 'cellar',
  pid: 4242,
  now: () => startedAt,
  // Refused at once: the wait for a lock let go of soon is in its own test below.
  waitMs: 0,
};

describe('lockDriver', () => {
  let dir: TempDir;
  let workRoot: string;
  let locks: DriverLock[];
  const lock = (options: DriverLockOptions = cellar): DriverLock => {
    const taken = lockDriver(workRoot, options);
    locks.push(taken);
    return taken;
  };
  const json = (...path: string[]): unknown =>
    JSON.parse(readFileSync(join(workRoot, ...path), 'utf8'));

  beforeEach(() => {
    dir = makeTempDir('driver-lock');
    workRoot = join(dir.path, 'work');
    locks = [];
  });
  afterEach(() => {
    for (const taken of locks) taken.release();
    dir.remove();
  });

  it('takes the lock in a new work root, which then records its Brewery and the holder', () => {
    const taken = lock();
    assert.equal(taken.held, true);
    assert.equal(taken.owner, 'cellar');
    assert.equal(taken.path, join(workRoot, 'drivers', 'cellar.lock'));
    assert.deepStrictEqual(json('brewery.json'), { brewery: 'acme/brewery' });
    assert.deepStrictEqual(json('drivers', 'cellar.holder.json'), {
      pid: 4242,
      startedAt: startedAt.toISOString(),
    });
  });

  it('refuses a second process of the same driver while the first holds the lock, naming it', () => {
    const first = lock();
    assert.throws(
      () => lock({ ...cellar, pid: 5151 }),
      (error: unknown) =>
        error instanceof DriverRunningError &&
        error.path === first.path &&
        error.holder?.pid === 4242 &&
        error.message.includes(`process 4242, started at ${startedAt.toISOString()}`),
    );
    assert.equal(first.held, true);
  });

  it('lets the other drivers of the same Brewery run beside it', () => {
    lock();
    const session = lock({ ...cellar, owner: 'session-7' });
    assert.equal(session.held, true);
  });

  it('leaves only the marker and the drivers in the work root, for the first driver and the next', () => {
    lock();
    lock({ ...cellar, owner: 'session-7' });
    assert.deepStrictEqual(readdirSync(workRoot).sort(), ['brewery.json', 'drivers']);
  });

  it('refuses a second process without naming a holder when the holder file is gone', () => {
    lock();
    rmSync(join(workRoot, 'drivers', 'cellar.holder.json'));
    assert.throws(
      () => lock({ ...cellar, pid: 5151 }),
      (error: unknown) =>
        error instanceof DriverRunningError &&
        error.holder === undefined &&
        !error.message.includes('by process') &&
        error.message.includes('is held. Stop it first'),
    );
  });

  it('refuses a driver of another Brewery, also once every driver of the first has stopped', () => {
    lock().release();
    assert.throws(
      () => lock({ ...cellar, brewery: 'other/brewery' }),
      (error: unknown) =>
        error instanceof OtherBreweryError &&
        error.brewery === 'acme/brewery' &&
        error.marker === join(workRoot, 'brewery.json'),
    );
    assert.deepStrictEqual(json('brewery.json'), { brewery: 'acme/brewery' });
  });

  it('takes the Brewery of the marker whatever its case, as GitHub does', () => {
    lock().release();
    assert.equal(lock({ ...cellar, brewery: 'Acme/Brewery' }).held, true);
  });

  it('takes a marker that records the Brewery in another case than this driver names it', () => {
    lock({ ...cellar, brewery: 'Acme/Brewery' }).release();
    assert.deepStrictEqual(json('brewery.json'), { brewery: 'Acme/Brewery' });
    assert.equal(lock({ ...cellar, brewery: 'acme/brewery' }).held, true);
  });

  it('can be taken again once released, and a second release does nothing', () => {
    const first = lock();
    first.release();
    assert.equal(first.held, false);
    first.release();
    assert.equal(lock({ ...cellar, pid: 5151 }).held, true);
    assert.deepStrictEqual(json('drivers', 'cellar.holder.json'), {
      pid: 5151,
      startedAt: startedAt.toISOString(),
    });
  });

  it('refuses an owner that is not one path segment, and a Brewery that is no owner/name', () => {
    assert.throws(() => lock({ ...cellar, owner: '../cellar' }), /one path segment/);
    assert.throws(() => lock({ ...cellar, brewery: 'brewery' }), /no owner\/name/);
  });

  it('refuses a work root whose marker cannot be read, and leaves the marker as it is', () => {
    lock().release();
    writeFileSync(join(workRoot, 'brewery.json'), 'not json');
    assert.throws(() => lock(), /cannot be read/);
    assert.equal(readFileSync(join(workRoot, 'brewery.json'), 'utf8'), 'not json');
  });

  it('reads a marker saved with a byte order mark and CRLF, as a Windows editor may save it', () => {
    lock().release();
    writeFileSync(join(workRoot, 'brewery.json'), '\uFEFF{ "brewery": "acme/brewery" }\r\n');
    assert.equal(lock().held, true);
  });

  it('refuses a marker that is not exactly a Brewery: another field, or no owner/name', () => {
    lock().release();
    const marker = join(workRoot, 'brewery.json');
    writeFileSync(marker, JSON.stringify({ brewery: 'acme/brewery', extra: 1 }));
    assert.throws(() => lock(), /cannot be read/);
    writeFileSync(marker, JSON.stringify({ brewery: 'acme' }));
    assert.throws(() => lock(), /cannot be read/);
  });

  it('lets its lock go when the holder file cannot be written, so a later try can take it', () => {
    const holder = join(workRoot, 'drivers', 'cellar.holder.json');
    mkdirSync(join(holder, 'in-the-way'), { recursive: true });
    // The write fails because a folder is in the way (EISDIR, or EPERM on Windows).
    assert.throws(
      () => lock(),
      (error: unknown) =>
        !(error instanceof DriverRunningError) &&
        ['EISDIR', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? ''),
    );
    rmSync(holder, { recursive: true });
    assert.equal(lock().held, true);
  });

  it('lets its lock go on release even when the holder file cannot be removed', () => {
    const first = lock();
    const holder = join(workRoot, 'drivers', 'cellar.holder.json');
    rmSync(holder);
    mkdirSync(join(holder, 'in-the-way'), { recursive: true });
    assert.doesNotThrow(() => first.release());
    assert.equal(first.held, false);
    rmSync(holder, { recursive: true });
    assert.equal(lock({ ...cellar, pid: 5151 }).held, true);
  });
});

const module = pathToFileURL(
  join(import.meta.dirname, '..', '..', 'src', 'engine', 'driver-lock.ts'),
);

// Another Foedrum process, on a thread of its own: takes the cellar's lock as process 4242 and
// says `locked`. Given `let go`, it lets go 5 s after the test sets `signal` and says `released`;
// given `hold`, it holds the lock until it is terminated.
const holderThread = (workRoot: string, then: 'let go' | 'hold', signal: Int32Array) =>
  new Worker(
    `const { parentPort, workerData } = require('node:worker_threads');
     (async () => {
       const { lockDriver } = await import(workerData.module);
       const { brewery, owner, workRoot } = workerData;
       const lock = lockDriver(workRoot, { brewery, owner, pid: 4242 });
       parentPort.postMessage('locked');
       // Kept where garbage collection cannot close it and free the lock.
       if (workerData.then === 'hold') return setInterval(() => lock, 60_000);
       Atomics.wait(workerData.signal, 0, 0);
       setTimeout(() => {
         lock.release();
         parentPort.postMessage('released');
       }, 5_000);
     })();`,
    {
      eval: true,
      // None of npm test's preload, which this process has run already (scripts/test-cpu-time.ts).
      execArgv: [],
      workerData: {
        module: module.href,
        brewery: cellar.brewery,
        owner: cellar.owner,
        workRoot,
        then,
        signal,
      },
    },
  );

describe('lockDriver against a holder on another thread', () => {
  let dir: TempDir;
  let workRoot: string;
  let workers: Worker[];
  let locks: DriverLock[];
  const holder = (then: 'let go' | 'hold', signal = new Int32Array(new SharedArrayBuffer(4))) => {
    const worker = holderThread(workRoot, then, signal);
    workers.push(worker);
    return worker;
  };
  const lock = (options: DriverLockOptions): DriverLock => {
    const taken = lockDriver(workRoot, options);
    locks.push(taken);
    return taken;
  };

  beforeEach(() => {
    dir = makeTempDir('driver-lock-thread');
    workRoot = join(dir.path, 'work');
    workers = [];
    locks = [];
  });
  afterEach(async () => {
    for (const taken of locks) taken.release();
    for (const worker of workers) await worker.terminate();
    dir.remove();
  });

  it('waits a little for a lock that is let go of soon, as Windows may free a dead process’s lock late', async () => {
    const signal = new Int32Array(new SharedArrayBuffer(4));
    const worker = holder('let go', signal);
    assert.deepEqual(await once(worker, 'message'), ['locked']);
    assert.throws(() => lockDriver(workRoot, cellar), DriverRunningError);

    // A loaded machine (#212): the holder lets go 5 s after this thread starts to wait, which
    // blocks it, more than the driver lock waits by default (2 s, which SQLite's busy wait
    // stretches to about 3 s on Windows), so only a wait that keeps to `waitMs` takes the lock.
    // The wait is what the test covers, not its length: given only a guard against a hang, it
    // lasts until the holder lets go, however late a loaded machine lets it (ADR 0070).
    Atomics.store(signal, 0, 1);
    Atomics.notify(signal, 0);
    const taken = lock({ ...cellar, pid: 5151, waitMs: hangGuardMs });

    assert.equal(taken.held, true);
    assert.deepEqual(await once(worker, 'message'), ['released']);
  });

  it('is taken over once a holder ends without releasing it', async () => {
    const worker = holder('hold');
    assert.deepEqual(await once(worker, 'message'), ['locked']);
    assert.throws(() => lockDriver(workRoot, cellar), DriverRunningError);

    assert.equal(await worker.terminate(), 1);
    const taken = lock({ ...cellar, pid: 5151 });

    assert.equal(taken.held, true);
    assert.equal(
      JSON.parse(readFileSync(join(workRoot, 'drivers', 'cellar.holder.json'), 'utf8')).pid,
      5151,
    );
  });
});

describe('driverRuns: whether any driver holds the work root (#1174)', () => {
  let dir: TempDir;
  let workRoot: string;
  let locks: DriverLock[];
  const lock = (owner = 'cellar'): DriverLock => {
    const taken = lockDriver(workRoot, { ...cellar, owner });
    locks.push(taken);
    return taken;
  };

  beforeEach(() => {
    dir = makeTempDir('driver-runs');
    workRoot = join(dir.path, 'work');
    locks = [];
  });
  afterEach(() => {
    for (const taken of locks) taken.release();
    dir.remove();
  });

  it('says none runs in a work root no driver ever took', () => {
    assert.equal(driverRuns(workRoot), false);
    mkdirSync(workRoot, { recursive: true });
    assert.equal(driverRuns(workRoot), false);
  });

  it('says the Cellar runs while it holds its lock, and none once it released it', () => {
    const cellarLock = lock();
    assert.equal(driverRuns(workRoot), true);
    cellarLock.release();
    assert.equal(driverRuns(workRoot), false);
  });

  it('says a driver runs when an interactive session holds the only lock', () => {
    lock('session-7');
    assert.equal(driverRuns(workRoot), true);
  });

  it('says a driver runs while one lock is held and another was released', () => {
    lock('session-7').release();
    lock('session-8');
    assert.equal(driverRuns(workRoot), true);
  });

  it('says none runs when only the files a driver left are there', () => {
    lock('session-7').release();
    writeFileSync(join(workRoot, 'drivers', 'notes.txt'), 'not a lock');
    writeFileSync(join(workRoot, 'drivers', 'cellar.holder.json'), '{"pid":4242}');
    assert.equal(driverRuns(workRoot), false);
  });

  describe("of one owner: whether serve's own lock is held (#1239)", () => {
    it('says the Cellar runs while it holds its lock, and not once it released it', () => {
      const cellarLock = lock();
      assert.equal(driverRuns(workRoot, 'cellar'), true);
      cellarLock.release();
      assert.equal(driverRuns(workRoot, 'cellar'), false);
    });

    it('says the Cellar does not run when only an interactive session holds a lock', () => {
      lock('session-7');
      assert.equal(driverRuns(workRoot, 'cellar'), false);
      assert.equal(driverRuns(workRoot), true);
    });

    it('says the Cellar runs beside an interactive session', () => {
      lock('session-7');
      lock();
      assert.equal(driverRuns(workRoot, 'cellar'), true);
    });

    it('says an owner runs only while it holds its own lock, whichever other does', () => {
      lock();
      assert.equal(driverRuns(workRoot, 'session-7'), false);
    });

    it('says the Cellar does not run in a work root no driver ever took', () => {
      assert.equal(driverRuns(workRoot, 'cellar'), false);
    });

    it('takes no lock from the owner that holds it, and keeps none after it asked', () => {
      const first = lock();
      assert.equal(driverRuns(workRoot, 'cellar'), true);
      assert.equal(first.held, true);
      first.release();
      assert.equal(lock().held, true, 'asking left no lock behind');
    });
  });

  it('takes no lock from the driver that holds it, and keeps none after it asked', () => {
    const first = lock();
    assert.equal(driverRuns(workRoot), true);
    assert.equal(first.held, true);
    assert.throws(() => lock(), DriverRunningError);
    first.release();
    assert.equal(driverRuns(workRoot), false);
    assert.equal(lock().held, true, 'asking left no lock behind');
  });
});
