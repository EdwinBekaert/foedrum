// The launch and the foreground run through a fake spawner, so no program starts (ADR 0021, #1419).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { foregroundProcessWith, launchProcessWith } from '../../src/platform/processes.ts';
import { FakeExitChild, fakeSpawner, recordedTimers } from '../helpers/fake-spawner.ts';

// Lets the events that are already queued run.
const settle = () => new Promise((resolve) => setImmediate(resolve));

const missing = Object.assign(new Error('spawn no-such-program ENOENT'), { code: 'ENOENT' });

describe('launchProcessWith', () => {
  it('starts the launcher with its file, arguments, folder and environment', async () => {
    const child = new FakeExitChild();
    const { spawned, spawner } = fakeSpawner(child);
    const done = launchProcessWith(spawner, recordedTimers())('wt', ['-d', 'C:\\work', ''], {
      cwd: '/work/tree',
      env: { PATH: '/bin', FOEDRUM_GIVEN: 'given' },
      timeoutMs: 5000,
    });
    child.exit(0);
    await done;
    assert.equal(spawned.length, 1);
    const [started] = spawned;
    assert.equal(started?.file, 'wt');
    assert.deepEqual(started?.args, ['-d', 'C:\\work', '']);
    assert.equal(started?.cwd, '/work/tree');
    assert.deepEqual(started?.env, { PATH: '/bin', FOEDRUM_GIVEN: 'given' });
  });

  it('asks for ignored stdio, so the window it opens holds none of our pipes', async () => {
    const child = new FakeExitChild();
    const { spawned, spawner } = fakeSpawner(child);
    const done = launchProcessWith(spawner, recordedTimers())('wt', [], {
      cwd: '/work/tree',
      timeoutMs: 5000,
    });
    child.exit(0);
    await done;
    assert.equal(spawned[0]?.stdio, 'ignore');
  });

  it('asks for the launcher detached, out of our process group and job', async () => {
    const child = new FakeExitChild();
    const { spawned, spawner } = fakeSpawner(child);
    const done = launchProcessWith(spawner, recordedTimers())('wt', [], {
      cwd: '/work/tree',
      timeoutMs: 5000,
    });
    child.exit(0);
    await done;
    assert.equal(spawned[0]?.detached, true);
  });

  it('answers the launcher exit code, with no kill and no error text', async () => {
    const child = new FakeExitChild();
    const { spawner } = fakeSpawner(child);
    const done = launchProcessWith(spawner, recordedTimers())('wt', [], {
      cwd: '/work/tree',
      timeoutMs: 5000,
    });
    child.exit(3);
    const result = await done;
    assert.equal(result.exitCode, 3);
    assert.equal(result.stderr, '');
    assert.equal(result.killed, undefined);
  });

  it('answers an exit code of 0 as 0', async () => {
    const child = new FakeExitChild();
    const { spawner } = fakeSpawner(child);
    const done = launchProcessWith(spawner, recordedTimers())('wt', [], {
      cwd: '/work/tree',
      timeoutMs: 5000,
    });
    child.exit(0);
    assert.equal((await done).exitCode, 0);
  });

  it('waits for the launcher to exit', async () => {
    const child = new FakeExitChild();
    const { spawner } = fakeSpawner(child);
    let answered = false;
    const done = launchProcessWith(spawner, recordedTimers())('wt', [], {
      cwd: '/work/tree',
      timeoutMs: 5000,
    }).then((result) => {
      answered = true;
      return result;
    });
    await settle();
    assert.equal(answered, false);
    child.exit(0);
    await done;
    assert.equal(answered, true);
  });

  it('sets the deadline for the time given', async () => {
    const child = new FakeExitChild();
    const { spawner } = fakeSpawner(child);
    const timers = recordedTimers();
    const done = launchProcessWith(spawner, timers)('wt', [], {
      cwd: '/work/tree',
      timeoutMs: 7500,
    });
    assert.deepEqual(timers.delays, [7500]);
    child.exit(0);
    await done;
  });

  it('kills the launcher through the spawner at its deadline, and answers timed-out', async () => {
    const child = new FakeExitChild(777);
    const { killed, spawner } = fakeSpawner(child);
    const timers = recordedTimers();
    const done = launchProcessWith(spawner, timers)('wt', [], {
      cwd: '/work/tree',
      timeoutMs: 5000,
    });
    assert.deepEqual(killed, []);
    timers.fire();
    const result = await done;
    assert.deepEqual(killed, [777]);
    assert.equal(result.exitCode, null);
    assert.equal(result.killed, 'timed-out');
    assert.equal(result.stderr, '');
  });

  it('clears the deadline once the launcher has exited', async () => {
    const child = new FakeExitChild();
    const { killed, spawner } = fakeSpawner(child);
    const timers = recordedTimers();
    const done = launchProcessWith(spawner, timers)('wt', [], {
      cwd: '/work/tree',
      timeoutMs: 5000,
    });
    child.exit(0);
    await done;
    // `fire` throws when no timer is set: the deadline is gone.
    assert.throws(() => timers.fire(), /no timer to fire/);
    assert.deepEqual(killed, []);
  });

  it('answers a launcher that cannot start with its error, at once', async () => {
    const child = new FakeExitChild('none');
    const { killed, spawner } = fakeSpawner(child);
    const timers = recordedTimers();
    const done = launchProcessWith(spawner, timers)('no-such-launcher', [], {
      cwd: '/work/tree',
      timeoutMs: 5000,
    });
    child.emit('error', missing);
    // At once: the deadline never fired.
    const result = await done;
    assert.equal(result.exitCode, null);
    assert.equal(result.killed, undefined);
    assert.match(result.stderr, /ENOENT/);
    assert.deepEqual(killed, []);
    assert.throws(() => timers.fire(), /no timer to fire/);
  });

  it('answers a spawner that throws with its error, at once', async () => {
    const { spawner } = fakeSpawner(missing);
    const result = await launchProcessWith(spawner, recordedTimers())('no-such-launcher', [], {
      cwd: '/work/tree',
      timeoutMs: 5000,
    });
    assert.equal(result.exitCode, null);
    assert.equal(result.killed, undefined);
    assert.match(result.stderr, /ENOENT/);
  });
});

describe('foregroundProcessWith', () => {
  it('starts the program with its file, arguments, folder and environment', async () => {
    const child = new FakeExitChild();
    const { spawned, spawner } = fakeSpawner(child);
    const done = foregroundProcessWith(spawner)('claude', ['--resume', 'one', ''], '/work/tree', {
      PATH: '/bin',
      FOEDRUM_GIVEN: 'given',
    });
    child.exit(0);
    await done;
    assert.equal(spawned.length, 1);
    const [started] = spawned;
    assert.equal(started?.file, 'claude');
    assert.deepEqual(started?.args, ['--resume', 'one', '']);
    assert.equal(started?.cwd, '/work/tree');
    assert.deepEqual(started?.env, { PATH: '/bin', FOEDRUM_GIVEN: 'given' });
  });

  it("asks for this process's stdio, so a person drives the program", async () => {
    const child = new FakeExitChild();
    const { spawned, spawner } = fakeSpawner(child);
    const done = foregroundProcessWith(spawner)('claude', [], '/work/tree', {});
    child.exit(0);
    await done;
    assert.equal(spawned[0]?.stdio, 'inherit');
  });

  // Asked for outright: the real spawner detaches on Linux and macOS when it is not told otherwise,
  // and the terminal's Ctrl+C would no longer reach the program (ADR 0126).
  it('asks for the program not detached, so it stays in our process group', async () => {
    const child = new FakeExitChild();
    const { spawned, spawner } = fakeSpawner(child);
    const done = foregroundProcessWith(spawner)('claude', [], '/work/tree', {});
    child.exit(0);
    await done;
    assert.equal(spawned.length, 1);
    assert.equal(spawned[0]?.detached, false);
  });

  it('answers its exit code once the program exits, and not before', async () => {
    const child = new FakeExitChild();
    const { spawner } = fakeSpawner(child);
    let answered = false;
    const done = foregroundProcessWith(spawner)('claude', [], '/work/tree', {}).then((code) => {
      answered = true;
      return code;
    });
    await settle();
    assert.equal(answered, false);
    child.exit(7);
    assert.equal(await done, 7);
  });

  it('answers an exit code of 0 as 0', async () => {
    const child = new FakeExitChild();
    const { spawner } = fakeSpawner(child);
    const done = foregroundProcessWith(spawner)('claude', [], '/work/tree', {});
    child.exit(0);
    assert.equal(await done, 0);
  });

  it('answers 1 when a signal ended the program', async () => {
    const child = new FakeExitChild();
    const { spawner } = fakeSpawner(child);
    const done = foregroundProcessWith(spawner)('claude', [], '/work/tree', {});
    child.exit(null, 'SIGTERM');
    assert.equal(await done, 1);
  });

  it('rejects with the error when the program cannot start', async () => {
    const child = new FakeExitChild('none');
    const { spawner } = fakeSpawner(child);
    const done = foregroundProcessWith(spawner)('no-such-program', [], '/work/tree', {});
    child.emit('error', missing);
    await assert.rejects(done, { code: 'ENOENT', message: missing.message });
  });

  it('rejects when the spawner throws', async () => {
    const { spawner } = fakeSpawner(missing);
    await assert.rejects(foregroundProcessWith(spawner)('no-such-program', [], '/work/tree', {}), {
      code: 'ENOENT',
      message: missing.message,
    });
  });
});
