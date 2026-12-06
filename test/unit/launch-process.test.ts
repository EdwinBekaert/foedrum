// The launch and the foreground run through a fake spawner, so no program starts (ADR 0021, #1419).

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';
import {
  type ChildHandle,
  foregroundProcessWith,
  launchProcessWith,
  type Spawner,
  type Timers,
} from '../../src/platform/processes.ts';

// A started program that does what the test tells it to. A launch or a foreground program has no
// pipes of ours; the streams only satisfy the handle's type. No pid: it did not start.
class FakeChild extends EventEmitter implements ChildHandle {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly pid: number | undefined;
  constructor(pid: number | 'none' = 4242) {
    super();
    this.pid = pid === 'none' ? undefined : pid;
  }
  exit(code: number | null, signal: NodeJS.Signals | null = null): void {
    this.emit('exit', code, signal);
  }
}

type Started = Parameters<Spawner['spawn']>[2] & { file: string; args: string[] };

const fakeSpawner = (child: FakeChild | Error = new FakeChild()) => {
  const spawned: Started[] = [];
  const killed: number[] = [];
  const spawner: Spawner = {
    spawn: (file, args, options) => {
      spawned.push({ file, args, ...options });
      if (child instanceof Error) throw child;
      return child;
    },
    killTree: (pid) => {
      killed.push(pid);
    },
  };
  return { spawned, killed, spawner };
};

// A clock whose timers run only when the test says so; it records the delay each was set for.
const clock = () => {
  const pending = new Map<number, { callback: () => void; ms: number }>();
  let next = 0;
  const timers: Timers = {
    set: (callback, ms) => {
      next += 1;
      pending.set(next, { callback, ms });
      return next;
    },
    clear: (timer) => {
      pending.delete(timer as number);
    },
  };
  const fire = (): void => {
    for (const [id, { callback }] of [...pending]) {
      pending.delete(id);
      callback();
    }
  };
  return { pending, timers, fire };
};

// Lets the events that are already queued run.
const settle = () => new Promise((resolve) => setImmediate(resolve));

const missing = Object.assign(new Error('spawn no-such-program ENOENT'), { code: 'ENOENT' });

describe('launchProcessWith', () => {
  it('starts the launcher with its file, arguments, folder and environment', async () => {
    const child = new FakeChild();
    const { spawned, spawner } = fakeSpawner(child);
    const done = launchProcessWith(spawner, clock().timers)('wt', ['-d', 'C:\\work', ''], {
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
    const child = new FakeChild();
    const { spawned, spawner } = fakeSpawner(child);
    const done = launchProcessWith(spawner, clock().timers)('wt', [], {
      cwd: '/work/tree',
      timeoutMs: 5000,
    });
    child.exit(0);
    await done;
    assert.equal(spawned[0]?.stdio, 'ignore');
  });

  it('asks for the launcher detached, out of our process group and job', async () => {
    const child = new FakeChild();
    const { spawned, spawner } = fakeSpawner(child);
    const done = launchProcessWith(spawner, clock().timers)('wt', [], {
      cwd: '/work/tree',
      timeoutMs: 5000,
    });
    child.exit(0);
    await done;
    assert.equal(spawned[0]?.detached, true);
  });

  it('answers the launcher exit code, with no kill and no error text', async () => {
    const child = new FakeChild();
    const { spawner } = fakeSpawner(child);
    const done = launchProcessWith(spawner, clock().timers)('wt', [], {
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
    const child = new FakeChild();
    const { spawner } = fakeSpawner(child);
    const done = launchProcessWith(spawner, clock().timers)('wt', [], {
      cwd: '/work/tree',
      timeoutMs: 5000,
    });
    child.exit(0);
    assert.equal((await done).exitCode, 0);
  });

  it('waits for the launcher to exit', async () => {
    const child = new FakeChild();
    const { spawner } = fakeSpawner(child);
    let answered = false;
    const done = launchProcessWith(spawner, clock().timers)('wt', [], {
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
    const child = new FakeChild();
    const { spawner } = fakeSpawner(child);
    const c = clock();
    const done = launchProcessWith(spawner, c.timers)('wt', [], {
      cwd: '/work/tree',
      timeoutMs: 7500,
    });
    assert.deepEqual(
      [...c.pending.values()].map(({ ms }) => ms),
      [7500],
    );
    child.exit(0);
    await done;
  });

  it('kills the launcher through the spawner at its deadline, and answers timed-out', async () => {
    const child = new FakeChild(777);
    const { killed, spawner } = fakeSpawner(child);
    const c = clock();
    const done = launchProcessWith(spawner, c.timers)('wt', [], {
      cwd: '/work/tree',
      timeoutMs: 5000,
    });
    assert.deepEqual(killed, []);
    c.fire();
    const result = await done;
    assert.deepEqual(killed, [777]);
    assert.equal(result.exitCode, null);
    assert.equal(result.killed, 'timed-out');
    assert.equal(result.stderr, '');
  });

  it('clears the deadline once the launcher has exited', async () => {
    const child = new FakeChild();
    const { killed, spawner } = fakeSpawner(child);
    const c = clock();
    const done = launchProcessWith(spawner, c.timers)('wt', [], {
      cwd: '/work/tree',
      timeoutMs: 5000,
    });
    child.exit(0);
    await done;
    assert.equal(c.pending.size, 0);
    assert.deepEqual(killed, []);
  });

  it('answers a launcher that cannot start with its error, at once', async () => {
    const child = new FakeChild('none');
    const { killed, spawner } = fakeSpawner(child);
    const c = clock();
    const done = launchProcessWith(spawner, c.timers)('no-such-launcher', [], {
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
    assert.equal(c.pending.size, 0);
  });

  it('answers a spawner that throws with its error, at once', async () => {
    const { spawner } = fakeSpawner(missing);
    const result = await launchProcessWith(spawner, clock().timers)('no-such-launcher', [], {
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
    const child = new FakeChild();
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
    const child = new FakeChild();
    const { spawned, spawner } = fakeSpawner(child);
    const done = foregroundProcessWith(spawner)('claude', [], '/work/tree', {});
    child.exit(0);
    await done;
    assert.equal(spawned[0]?.stdio, 'inherit');
  });

  // In our process group, so the terminal's Ctrl+C reaches it (ADR 0126).
  it('keeps the program in our process group, not detached', async () => {
    const child = new FakeChild();
    const { spawned, spawner } = fakeSpawner(child);
    const done = foregroundProcessWith(spawner)('claude', [], '/work/tree', {});
    child.exit(0);
    await done;
    assert.equal(spawned.length, 1);
    assert.notEqual(spawned[0]?.detached, true);
  });

  it('answers its exit code once the program exits, and not before', async () => {
    const child = new FakeChild();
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
    const child = new FakeChild();
    const { spawner } = fakeSpawner(child);
    const done = foregroundProcessWith(spawner)('claude', [], '/work/tree', {});
    child.exit(0);
    assert.equal(await done, 0);
  });

  it('answers 1 when a signal ended the program', async () => {
    const child = new FakeChild();
    const { spawner } = fakeSpawner(child);
    const done = foregroundProcessWith(spawner)('claude', [], '/work/tree', {});
    child.exit(null, 'SIGTERM');
    assert.equal(await done, 1);
  });

  it('rejects with the error when the program cannot start', async () => {
    const child = new FakeChild('none');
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
