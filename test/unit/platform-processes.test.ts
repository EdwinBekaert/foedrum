import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { jobObjectCommand } from '../../src/platform/job-object.ts';
import {
  belowNormalCommand,
  DEFAULT_MAX_OUTPUT_BYTES,
  type ExecProcess,
  type ExecResult,
  execProcessWith,
  isPidAlive,
  type Kill,
  killProcessTree,
  nicedCommand,
  nodeSpawnOptions,
  processSpawner,
  runProcessThrough,
  type Spawner,
  shellCommand,
  spawnCommand,
  startCommand,
  stopOnSignals,
  streamProcessWith,
  type Timers,
  whyKilled,
} from '../../src/platform/processes.ts';
import { FakeExitChild, fakeSpawner } from '../helpers/fake-spawner.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const failingWith =
  (code: string): Kill =>
  () => {
    throw Object.assign(new Error(code), { code });
  };

describe('isPidAlive', () => {
  it('is true when signal 0 reaches the process', () => {
    assert.equal(
      isPidAlive(42, () => undefined),
      true,
    );
  });

  it('is false when the process does not exist', () => {
    assert.equal(isPidAlive(42, failingWith('ESRCH')), false);
  });

  // A live session of another user must not look ended, or its worktree would be removed.
  it('is true when the process exists but belongs to someone else', () => {
    assert.equal(isPidAlive(42, failingWith('EPERM')), true);
  });

  it('is true for the current process', () => {
    assert.equal(isPidAlive(process.pid), true);
  });
});

describe('killProcessTree', () => {
  const recorder = () => {
    const signals: [number, string][] = [];
    const taskkills: number[] = [];
    return {
      signals,
      taskkills,
      signal: (pid: number, signal: NodeJS.Signals) => {
        signals.push([pid, signal]);
      },
      taskkill: (pid: number) => {
        taskkills.push(pid);
      },
    };
  };

  // A clock whose timers run only when the test says so.
  const clock = () => {
    const pending: { callback: () => void; ms: number }[] = [];
    const timers: Timers = {
      set: (callback, ms) => {
        pending.push({ callback, ms });
        return pending.length;
      },
      clear: () => {},
    };
    const fire = () => {
      for (const { callback } of pending.splice(0)) callback();
    };
    return { pending, timers, fire };
  };

  it('runs taskkill for the whole tree on Windows', () => {
    const r = recorder();
    const c = clock();
    killProcessTree(42, {
      platform: 'win32',
      signal: r.signal,
      taskkill: r.taskkill,
      timers: c.timers,
    });
    assert.deepEqual(r.taskkills, [42]);
    assert.deepEqual(r.signals, []);
    assert.deepEqual(c.pending, []);
  });

  // A process that leads a group asks no one else to stop: npm run check, killed by the gate,
  // kills its own steps' groups on SIGTERM, which SIGKILL would not let it do.
  for (const platform of ['linux', 'darwin'] as const) {
    it(`asks the process group to stop on ${platform}, and kills it after 2 to 3 s`, () => {
      const r = recorder();
      const c = clock();
      killProcessTree(42, { platform, signal: r.signal, taskkill: r.taskkill, timers: c.timers });
      assert.deepEqual(r.signals, [[-42, 'SIGTERM']]);
      assert.equal(c.pending.length, 1);
      const graceMs = c.pending[0]?.ms ?? 0;
      assert.ok(graceMs >= 2000 && graceMs <= 3000, String(graceMs));
      c.fire();
      assert.deepEqual(r.signals, [
        [-42, 'SIGTERM'],
        [-42, 'SIGKILL'],
      ]);
      assert.deepEqual(r.taskkills, []);
    });
  }

  it('signals the process itself when it leads no group', () => {
    const r = recorder();
    const c = clock();
    const signal = (pid: number, name: NodeJS.Signals) => {
      r.signal(pid, name);
      if (pid < 0) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
    };
    killProcessTree(42, { platform: 'linux', signal, taskkill: r.taskkill, timers: c.timers });
    assert.deepEqual(r.signals, [
      [-42, 'SIGTERM'],
      [42, 'SIGTERM'],
    ]);
    c.fire();
    // Only the process that took the SIGTERM: the group was never there.
    assert.deepEqual(r.signals.slice(2), [[42, 'SIGKILL']]);
  });

  // By the time of the SIGKILL the system may have given the pid to an unrelated process.
  it('sends SIGKILL to nothing else when the group that took the SIGTERM is gone', () => {
    const r = recorder();
    const c = clock();
    let groupGone = false;
    const signal = (pid: number, name: NodeJS.Signals) => {
      if (pid < 0 && groupGone) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
      r.signal(pid, name);
    };
    killProcessTree(42, { platform: 'linux', signal, timers: c.timers });
    groupGone = true;
    c.fire();
    assert.deepEqual(r.signals, [[-42, 'SIGTERM']]);
  });

  it('ignores a process that is already gone', () => {
    const c = clock();
    const signal = () => {
      throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
    };
    assert.doesNotThrow(() => killProcessTree(42, { platform: 'linux', signal, timers: c.timers }));
    assert.deepEqual(c.pending, []);
  });

  it('ignores a process that ends during the grace period', () => {
    const c = clock();
    let gone = false;
    const signal = () => {
      if (gone) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
    };
    killProcessTree(42, { platform: 'linux', signal, timers: c.timers });
    gone = true;
    assert.doesNotThrow(() => c.fire());
  });
});

// The shared recording spawner, with the runner that starts its programs.
const fakeRunner = (child?: FakeExitChild | Error) => {
  const fake = fakeSpawner(child);
  return { ...fake, exec: execProcessWith(fake.spawner) };
};

// Lets the stream events that are already queued run.
const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('execProcessWith', () => {
  it('starts the program with its arguments, directory and environment', async () => {
    const child = new FakeExitChild();
    const { spawned, exec } = fakeRunner(child);
    const done = exec('git', ['status'], { cwd: '/work/tree', env: { PATH: '/bin' } });
    child.close(0);
    await done;
    assert.deepEqual(spawned, [
      { file: 'git', args: ['status'], cwd: '/work/tree', env: { PATH: '/bin' }, jobObject: false },
    ]);
  });

  it('asks the spawner to start the program below normal priority only when the caller does (ADR 0413)', async () => {
    const child = new FakeExitChild();
    const { spawned, exec } = fakeRunner(child);
    const low = exec('npm', ['test'], { cwd: '/work/tree', env: {}, belowNormal: true });
    const plain = exec('git', ['status'], { cwd: '/work/tree', env: {} });
    child.close(0);
    await Promise.all([low, plain]);
    assert.deepEqual(
      spawned.map(({ file, belowNormal }) => [file, belowNormal]),
      [
        ['npm', true],
        ['git', undefined],
      ],
    );
  });

  it("uses this process's environment by default", async () => {
    const child = new FakeExitChild();
    const { spawned, exec } = fakeRunner(child);
    const done = exec('git', [], { cwd: '/work/tree' });
    child.close(0);
    await done;
    assert.equal(spawned[0]?.env, process.env);
  });

  it('answers with the exit code, stdout and stderr apart, and both in the order they came', async () => {
    const child = new FakeExitChild();
    const { exec } = fakeRunner(child);
    const done = exec('npm', ['test'], { cwd: '/work/tree' });
    child.stdout.write('one\n');
    await settle();
    child.stderr.write('two\n');
    await settle();
    child.stdout.write('three\n');
    await settle();
    child.close(3);
    assert.deepEqual(await done, {
      exitCode: 3,
      stdout: 'one\nthree\n',
      stderr: 'two\n',
      output: 'one\ntwo\nthree\n',
    });
  });

  // Windows reports a crash as an exit code above 2^31, which the Job Object helper passes on.
  it('passes on an exit code above 2^31 as it came', async () => {
    const child = new FakeExitChild();
    const { exec } = fakeRunner(child);
    const done = exec('node', ['-e', ''], { cwd: '/work/tree', jobObject: true });
    child.close(3221225786);
    assert.equal((await done).exitCode, 3221225786);
  });

  it('writes its input to stdin and closes it, asking for a pipe only then', async () => {
    const child = new FakeExitChild();
    const { spawned, exec } = fakeRunner(child);
    let input = '';
    child.stdin.setEncoding('utf8').on('data', (chunk: string) => {
      input += chunk;
    });
    let ended = false;
    child.stdin.on('finish', () => {
      ended = true;
    });
    const done = exec('gh', ['api', '--input', '-'], { cwd: '/work', stdin: '{"body":"✓"}' });
    await settle();
    child.close(0);
    await done;
    await settle();
    assert.equal(input, '{"body":"✓"}');
    assert.equal(ended, true);
    const plain = new FakeExitChild();
    const second = fakeRunner(plain);
    const without = second.exec('git', [], { cwd: '/work' });
    plain.close(0);
    await without;
    assert.deepEqual(
      [spawned[0]?.stdin === true, second.spawned[0]?.stdin === true],
      [true, false],
    );
  });

  // gh may exit before reading its stdin (a refused argument); the write then fails with EPIPE,
  // which must not crash the engine.
  it('answers from how the process ended when its stdin cannot be written', async () => {
    const child = new FakeExitChild();
    const { exec } = fakeRunner(child);
    const done = exec('gh', [], { cwd: '/work', stdin: 'body' });
    child.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
    child.stderr.write('unknown flag');
    child.close(1);
    assert.deepEqual(await done, {
      exitCode: 1,
      stdout: '',
      stderr: 'unknown flag',
      output: 'unknown flag',
    });
  });

  // A program that runs without its input would answer something else.
  it('answers as not started, and ends the tree, when stdin was given but has no pipe', async () => {
    const child = new FakeExitChild(77);
    Object.assign(child, { stdin: null });
    const { killed, exec } = fakeRunner(child);
    const done = exec('gh', [], { cwd: '/work', stdin: 'body' });
    child.stdout.write('HTTP/1.1 200 OK\n');
    await settle();
    child.close(0);
    const result = await done;
    assert.equal(result.exitCode, null);
    assert.equal(result.killed, undefined);
    assert.match(result.stderr, /^gh: no pipe to its stdin/);
    assert.deepEqual(killed, [77]);
  });

  // bwrap's --info-fd and --block-fd, a network stack's --ready-fd.
  it('gives the program its extra pipes as file descriptors 3 and up, handed over once it started', async () => {
    const child = new FakeExitChild();
    const three = new PassThrough();
    const four = new PassThrough();
    Object.assign(child, { stdio: [child.stdin, child.stdout, child.stderr, three, four] });
    const { spawned, exec } = fakeRunner(child);
    const handed: (readonly unknown[])[] = [];
    const done = exec('bwrap', ['--info-fd', '3'], {
      cwd: '/work',
      pipes: { count: 2, onPipes: (pipes) => handed.push(pipes) },
    });
    assert.equal(handed.length, 1);
    assert.equal(handed[0]?.[0], three);
    assert.equal(handed[0]?.[1], four);
    assert.equal(handed[0]?.length, 2);
    child.close(0);
    assert.equal((await done).exitCode, 0);
    assert.equal(spawned[0]?.pipes, 2);
    // Without the option, none is asked for.
    const other = new FakeExitChild();
    const plain = fakeRunner(other);
    const without = plain.exec('git', [], { cwd: '/work' });
    other.close(0);
    await without;
    assert.equal(plain.spawned[0]?.pipes, undefined);
  });

  it('starts nothing, and says so, when pipes come with a command line or a Job Object on Windows', async () => {
    const pipes = { count: 1, onPipes: () => {} };
    // A child that ends, should one start.
    const started = (child: FakeExitChild, running: Promise<ExecResult>) =>
      settle().then(() => {
        child.close(0);
        return running;
      });
    const lineChild = new FakeExitChild();
    const lined = fakeRunner(lineChild);
    const shell = await started(
      lineChild,
      lined.exec('npm test', [], { cwd: '/work', shell: true, pipes }),
    );
    assert.equal(shell.exitCode, null);
    assert.match(shell.stderr, /npm test: extra pipes cannot go through/);
    assert.deepEqual(lined.spawned, []);
    const jobChild = new FakeExitChild();
    const held = fakeSpawner(jobChild);
    held.spawner.jobObjects = true;
    const exec = execProcessWith(held.spawner);
    const job = await started(
      jobChild,
      exec('bwrap', [], { cwd: '/work', jobObject: true, pipes }),
    );
    assert.equal(job.exitCode, null);
    assert.match(job.stderr, /bwrap: extra pipes cannot go through/);
    assert.deepEqual(held.spawned, []);
  });

  it('answers as not started, and ends the tree, when the program has fewer pipes than asked', async () => {
    const child = new FakeExitChild(78);
    const { killed, exec } = fakeRunner(child);
    let handed = false;
    const done = exec('bwrap', [], {
      cwd: '/work',
      pipes: { count: 1, onPipes: () => (handed = true) },
    });
    child.close(0);
    const result = await done;
    assert.equal(result.exitCode, null);
    assert.match(result.stderr, /^bwrap: no pipe 3/);
    assert.deepEqual(killed, [78]);
    assert.equal(handed, false);
  });

  // On Windows a .cmd or .bat file runs through cmd.exe, which hands its program the standard
  // three only.
  it('starts nothing, and says so, when pipes come with a file that runs through the shell', async () => {
    const pipes = { count: 1, onPipes: () => {} };
    for (const resolved of ['C:\\tools\\stack.cmd', 'C:\\tools\\STACK.BAT']) {
      const child = new FakeExitChild();
      const held = fakeSpawner(child);
      held.spawner.resolve = () => resolved;
      const exec = execProcessWith(held.spawner);
      const running = exec('stack', [], { cwd: '/work', pipes });
      await settle();
      child.close(0);
      const result = await running;
      assert.equal(result.exitCode, null, resolved);
      assert.match(result.stderr, /stack: extra pipes cannot go through a shell/, resolved);
      assert.deepEqual(held.spawned, [], resolved);
    }
    // A name that only starts like one is no batch file.
    const child = new FakeExitChild();
    Object.assign(child, {
      stdio: [child.stdin, child.stdout, child.stderr, new PassThrough()],
    });
    const near = fakeSpawner(child);
    near.spawner.resolve = () => 'C:\\tools\\stack.cmdline.exe';
    const running = execProcessWith(near.spawner)('stack', [], { cwd: '/work', pipes });
    await settle();
    child.close(0);
    assert.equal((await running).exitCode, 0);
  });

  // The deadline, the stop and the tree kill stay the runner's with extra pipes.
  it('ends the tree and destroys the extra pipes when the signal aborts a run that has them', async () => {
    const child = new FakeExitChild(79);
    const three = new PassThrough();
    const four = new PassThrough();
    Object.assign(child, { stdio: [child.stdin, child.stdout, child.stderr, three, four] });
    const { killed, exec } = fakeRunner(child);
    const stop = new AbortController();
    const done = exec('slirp4netns', [], {
      cwd: '/work',
      signal: stop.signal,
      pipes: { count: 2, onPipes: () => {} },
    });
    stop.abort();
    const result = await done;
    assert.equal(result.killed, 'stopped');
    assert.deepEqual(killed, [79]);
    assert.deepEqual([three.destroyed, four.destroyed], [true, true]);
  });

  it('keeps a character whose bytes arrive in two chunks', async () => {
    const child = new FakeExitChild();
    const { exec } = fakeRunner(child);
    const done = exec('npm', ['test'], { cwd: '/work/tree' });
    const bytes = Buffer.from('café', 'utf8');
    child.stdout.write(bytes.subarray(0, 4));
    child.stdout.write(bytes.subarray(4));
    await settle();
    child.close(0);
    assert.equal((await done).stdout, 'café');
  });

  // A failing npm run check writes to stderr, and the gate shows `output` to the user.
  it('keeps a character whose bytes arrive in two chunks on stderr, in stderr and in output', async () => {
    const child = new FakeExitChild();
    const { exec } = fakeRunner(child);
    const done = exec('npm', ['run', 'check'], { cwd: '/work/tree' });
    const bytes = Buffer.from('café\n', 'utf8');
    child.stderr.write(bytes.subarray(0, 4));
    child.stderr.write(bytes.subarray(4));
    await settle();
    child.close(3);
    const result = await done;
    assert.equal(result.stderr, 'café\n');
    assert.equal(result.output, 'café\n');
  });

  // A crash or the OOM killer: the process ran, and something other than the runner ended it.
  it('answers with the signal that ended the process when the runner did not send it', async () => {
    const child = new FakeExitChild();
    const { exec } = fakeRunner(child);
    const done = exec('/bin/sh', ['-c', 'node --test'], { cwd: '/work/tree' });
    child.stdout.write('ok 1\n');
    await settle();
    child.close(null, 'SIGSEGV');
    assert.deepEqual(await done, {
      exitCode: null,
      stdout: 'ok 1\n',
      stderr: '',
      output: 'ok 1\n',
      signal: 'SIGSEGV',
    });
  });

  it('answers without an exit code, with the reason, when the program cannot start', async () => {
    const child = new FakeExitChild('none');
    const { exec } = fakeRunner(child);
    const done = exec('nope', [], { cwd: '/work/tree' });
    child.emit('error', new Error('spawn nope ENOENT'));
    const result = await done;
    assert.equal(result.exitCode, null);
    assert.equal(result.output, 'spawn nope ENOENT');
    assert.equal(result.stderr, 'spawn nope ENOENT');
    assert.equal(result.killed, undefined);
  });

  it('keeps what the process wrote and adds the reason when it fails afterwards', async () => {
    const child = new FakeExitChild();
    const { exec } = fakeRunner(child);
    const done = exec('git', ['fetch'], { cwd: '/work/tree' });
    child.stderr.write('remote: counting\n');
    await settle();
    child.emit('error', new Error('read EPIPE'));
    const result = await done;
    assert.equal(result.exitCode, null);
    assert.equal(result.stderr, 'remote: counting\nread EPIPE');
    assert.equal(result.output, 'remote: counting\nread EPIPE');
  });

  it('answers without an exit code, with the reason, when spawn itself throws', async () => {
    const { exec } = fakeRunner(new Error('spawn EINVAL'));
    const result = await exec('claude.cmd', [], { cwd: '/work/tree' });
    assert.equal(result.exitCode, null);
    assert.equal(result.output, 'spawn EINVAL');
  });

  // On Windows a bare name would be looked up in the child's working directory first, where a
  // repository can plant its own git.exe.
  it('starts the file the spawner resolves the name to, in its environment', async () => {
    const child = new FakeExitChild();
    const { spawned, spawner } = fakeSpawner(child);
    const resolved: [string, NodeJS.ProcessEnv][] = [];
    const exec = execProcessWith({
      ...spawner,
      resolve: (file, env) => {
        resolved.push([file, env]);
        return 'C:\\Program Files\\Git\\cmd\\git.exe';
      },
    });
    const env = { PATH: 'C:\\Program Files\\Git\\cmd' };
    const done = exec('git', ['status'], { cwd: 'D:\\work\\tree', env });
    child.close(0);
    await done;
    assert.deepEqual(resolved, [['git', env]]);
    assert.equal(spawned[0]?.file, 'C:\\Program Files\\Git\\cmd\\git.exe');
  });

  // A check's command is a line for the platform shell, not a program to look up.
  it('starts a command line through the shell as it is, without resolving it', async () => {
    const child = new FakeExitChild();
    const { spawned, spawner } = fakeSpawner(child);
    const resolved: string[] = [];
    const exec = execProcessWith({
      ...spawner,
      resolve: (file) => {
        resolved.push(file);
        return file;
      },
    });
    const done = exec('npm test', [], { cwd: '/work/tree', env: { PATH: '/bin' }, shell: true });
    child.close(0);
    await done;
    assert.deepEqual(resolved, []);
    assert.deepEqual(spawned, [
      {
        file: 'npm test',
        args: [],
        cwd: '/work/tree',
        env: { PATH: '/bin' },
        jobObject: false,
        shell: true,
      },
    ]);
  });

  it('starts nothing, and says so, when a command line comes with arguments', async () => {
    const child = new FakeExitChild();
    const { spawned, exec } = fakeRunner(child);
    const done = exec('npm test', ['--watch'], { cwd: '/work/tree', shell: true });
    // Ends a child that was started all the same, so the test fails instead of waiting.
    await settle();
    child.close(0);
    const result = await done;
    assert.deepEqual(spawned, []);
    assert.equal(result.exitCode, null);
    assert.match(result.output, /a command line for the shell takes no arguments/);
  });

  it('starts nothing, and says so, when the name resolves to no file', async () => {
    const child = new FakeExitChild();
    const { spawned, spawner } = fakeSpawner(child);
    const exec = execProcessWith({ ...spawner, resolve: () => undefined });
    const done = exec('git', ['status'], { cwd: '/work/tree' });
    // Ends a child that was started all the same, so the test fails instead of waiting.
    await settle();
    child.close(0);
    const result = await done;
    assert.deepEqual(spawned, []);
    assert.equal(result.exitCode, null);
    assert.match(result.output, /git: not found on PATH/);
    assert.equal(result.stderr, result.output);
  });

  describe('with a deadline', () => {
    beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }));
    afterEach(() => mock.timers.reset());

    it('kills the whole tree at the deadline and answers at once, as timed out', async () => {
      const child = new FakeExitChild(77);
      const { killed, exec } = fakeRunner(child);
      let result: ExecResult | undefined;
      const done = exec('npm', ['test'], { cwd: '/work/tree', timeoutMs: 1000 }).then((r) => {
        result = r;
      });
      child.stdout.write('started\n');
      await settle();
      mock.timers.tick(999);
      await settle();
      assert.deepEqual(killed, []);
      assert.equal(result, undefined);
      // The child's output pipes stay open: a grandchild may hold them.
      mock.timers.tick(1);
      await done;
      assert.deepEqual(killed, [77]);
      assert.deepEqual(result, {
        exitCode: null,
        stdout: 'started\n',
        stderr: '',
        output: 'started\n',
        killed: 'timed-out',
      });
      assert.ok(child.stdout.destroyed && child.stderr.destroyed, 'stops reading its output');
    });

    it('kills nothing once the process has ended', async () => {
      const child = new FakeExitChild();
      const { killed, exec } = fakeRunner(child);
      const done = exec('npm', ['test'], { cwd: '/work/tree', timeoutMs: 1000 });
      child.close(0);
      assert.equal((await done).killed, undefined);
      mock.timers.tick(5000);
      assert.deepEqual(killed, []);
    });

    it('answers once, as timed out, when the process closes after being killed', async () => {
      const child = new FakeExitChild();
      const { killed, exec } = fakeRunner(child);
      const done = exec('npm', ['test'], { cwd: '/work/tree', timeoutMs: 10 });
      mock.timers.tick(10);
      child.emit('close', null);
      assert.equal((await done).killed, 'timed-out');
      assert.equal(killed.length, 1);
    });

    it('kills nothing at the deadline when the program never started', async () => {
      const child = new FakeExitChild('none');
      const { killed, exec } = fakeRunner(child);
      const done = exec('npm', ['test'], { cwd: '/work/tree', timeoutMs: 10 });
      mock.timers.tick(10);
      assert.equal((await done).killed, 'timed-out');
      assert.deepEqual(killed, []);
    });
  });

  it('kills the whole tree when the signal aborts and answers at once, as stopped', async () => {
    const child = new FakeExitChild(78);
    const { killed, exec } = fakeRunner(child);
    const stop = new AbortController();
    const done = exec('npm', ['test'], { cwd: '/work/tree', signal: stop.signal });
    child.stderr.write('partial\n');
    await settle();
    stop.abort();
    const result = await done;
    assert.deepEqual(killed, [78]);
    assert.equal(result.killed, 'stopped');
    assert.equal(result.exitCode, null);
    assert.equal(result.output, 'partial\n');
  });

  // A hook or a diff of untrusted content can write without end; the deadline does not bound
  // the memory that takes.
  describe('with an output limit', () => {
    it('kills the whole tree when stdout and stderr together pass it, and answers at once', async () => {
      const child = new FakeExitChild(79);
      const { killed, exec } = fakeRunner(child);
      const done = exec('git', ['log', '-p'], { cwd: '/work/tree', maxOutputBytes: 10 });
      child.stdout.write('12345');
      await settle();
      child.stderr.write('678');
      await settle();
      assert.deepEqual(killed, []);
      child.stdout.write('abc');
      await settle();
      // Ends a child the runner did not kill, so the test fails instead of waiting.
      child.close(0);
      // What came within the limit; never the chunk that passed it.
      assert.deepEqual(await done, {
        exitCode: null,
        stdout: '12345',
        stderr: '678',
        output: '12345678',
        killed: 'too-much-output',
      });
      assert.deepEqual(killed, [79]);
      assert.ok(child.stdout.destroyed && child.stderr.destroyed, 'stops reading its output');
    });

    it('counts bytes, not characters', async () => {
      const child = new FakeExitChild();
      const { exec } = fakeRunner(child);
      const done = exec('git', ['log'], { cwd: '/work/tree', maxOutputBytes: 7 });
      // Four characters, eight bytes.
      child.stdout.write('éééé');
      await settle();
      child.close(0);
      assert.equal((await done).killed, 'too-much-output');
    });

    it('lets a process that writes exactly the limit end by itself', async () => {
      const child = new FakeExitChild();
      const { killed, exec } = fakeRunner(child);
      const done = exec('git', ['log'], { cwd: '/work/tree', maxOutputBytes: 4 });
      child.stdout.write('ab');
      child.stderr.write('é');
      await settle();
      child.close(0);
      assert.deepEqual(await done, { exitCode: 0, stdout: 'ab', stderr: 'é', output: 'abé' });
      assert.deepEqual(killed, []);
    });

    it('is 4 MiB when the caller gives none', async () => {
      const child = new FakeExitChild(80);
      const { killed, exec } = fakeRunner(child);
      const done = exec('git', ['log', '-p'], { cwd: '/work/tree' });
      child.stdout.write('x'.repeat(DEFAULT_MAX_OUTPUT_BYTES));
      await settle();
      assert.deepEqual(killed, []);
      child.stderr.write('y');
      await settle();
      child.close(0);
      const result = await done;
      assert.equal(result.killed, 'too-much-output');
      assert.equal(result.output.length, 4 * 1024 * 1024);
      assert.deepEqual(killed, [80]);
    });
  });

  describe('in a Job Object', () => {
    // A spawner that holds processes in jobs, as the real one does on Windows.
    const jobSpawner = (child: FakeExitChild, jobObjects = true) => {
      const { spawned, spawner } = fakeSpawner(child);
      spawner.jobObjects = jobObjects;
      const asked = () => spawned.map(({ jobObject }) => jobObject);
      return { asked, exec: execProcessWith(spawner) };
    };
    // What the helper writes when it could not start the program inside a job.
    const refusal = 'foedrum job object: PowerShell runs in ConstrainedLanguage mode\r\n';

    it('asks the spawner for a job only when the caller does', async () => {
      const child = new FakeExitChild();
      const { asked, exec } = jobSpawner(child);
      const held = exec('claude', [], { cwd: '/work/tree', jobObject: true });
      const plain = exec('git', [], { cwd: '/work/tree' });
      child.close(0);
      await Promise.all([held, plain]);
      assert.deepEqual(asked(), [true, false]);
    });

    // Fail closed: a program that cannot be held in a job must not run outside one.
    it('answers without an exit code, with the reason, when the helper could not start it', async () => {
      const child = new FakeExitChild();
      const { exec } = jobSpawner(child);
      const done = exec('C:\\tools\\claude.exe', ['-p'], { cwd: 'D:\\work', jobObject: true });
      child.stdout.write(refusal);
      await settle();
      child.close(125);
      const reason =
        'C:\\tools\\claude.exe: cannot run in a Job Object: PowerShell runs in ConstrainedLanguage mode';
      assert.deepEqual(await done, { exitCode: null, stdout: '', stderr: reason, output: reason });
    });

    // The program's own exit code 125 and output stay its own.
    it('keeps the answer of a program that ran, whatever its exit code', async () => {
      const child = new FakeExitChild();
      const { exec } = jobSpawner(child);
      const done = exec('C:\\tools\\tool.exe', [], { cwd: 'D:\\work', jobObject: true });
      child.stdout.write('done\n');
      await settle();
      child.close(125);
      assert.deepEqual(await done, {
        exitCode: 125,
        stdout: 'done\n',
        stderr: '',
        output: 'done\n',
      });
    });

    it('keeps the answer when the program also wrote to stderr', async () => {
      const child = new FakeExitChild();
      const { exec } = jobSpawner(child);
      const done = exec('C:\\tools\\tool.exe', [], { cwd: 'D:\\work', jobObject: true });
      child.stdout.write(refusal);
      child.stderr.write('mine\n');
      await settle();
      child.close(125);
      assert.equal((await done).exitCode, 125);
    });

    // Windows PowerShell may start its stdout with a byte order mark (CLAUDE.md: parsers tolerate
    // a BOM).
    it('reads the refusal after a byte order mark', async () => {
      const child = new FakeExitChild();
      const { exec } = jobSpawner(child);
      const done = exec('C:\\tools\\claude.exe', [], { cwd: 'D:\\work', jobObject: true });
      child.stdout.write(`\uFEFF${refusal}`);
      await settle();
      child.close(125);
      const result = await done;
      assert.equal(result.exitCode, null);
      assert.equal(
        result.stderr,
        'C:\\tools\\claude.exe: cannot run in a Job Object: PowerShell runs in ConstrainedLanguage mode',
      );
    });

    // Only the helper's own exit code makes its line a refusal.
    it('keeps the answer of a program that wrote the refusal line itself and exited otherwise', async () => {
      for (const code of [0, 1]) {
        const child = new FakeExitChild();
        const { exec } = jobSpawner(child);
        const done = exec('C:\\tools\\tool.exe', [], { cwd: 'D:\\work', jobObject: true });
        child.stdout.write(refusal);
        await settle();
        child.close(code);
        assert.deepEqual(await done, {
          exitCode: code,
          stdout: refusal,
          stderr: '',
          output: refusal,
        });
      }
    });

    // Elsewhere, and without the option, no helper runs, so nothing it could say is looked for.
    it('reads nothing as the helper when no job was asked for or none is held', async () => {
      for (const [jobObjects, jobObject] of [
        [false, true],
        [true, false],
      ] as const) {
        const child = new FakeExitChild();
        const { exec } = jobSpawner(child, jobObjects);
        const done = exec('/usr/bin/tool', [], { cwd: '/work', jobObject });
        child.stdout.write(refusal);
        await settle();
        child.close(125);
        assert.equal((await done).exitCode, 125);
      }
    });
  });

  it('starts nothing when the signal has already aborted', async () => {
    const { spawned, exec } = fakeRunner();
    const result = await exec('npm', ['test'], { cwd: '/work/tree', signal: AbortSignal.abort() });
    assert.deepEqual(spawned, []);
    assert.equal(result.killed, 'stopped');
    assert.equal(result.exitCode, null);
  });

  it('kills nothing when the signal aborts after the process ended', async () => {
    const child = new FakeExitChild();
    const { killed, exec } = fakeRunner(child);
    const stop = new AbortController();
    const done = exec('npm', ['test'], { cwd: '/work/tree', signal: stop.signal });
    child.close(0);
    await done;
    stop.abort();
    assert.deepEqual(killed, []);
  });
});

// The brewer runner reads claude's stream-json as it comes: a long attempt writes far more than
// 4 MiB in total, but each line is one event.
describe('streamProcessWith', () => {
  const streamer = (child: FakeExitChild | Error = new FakeExitChild(), jobObjects = false) => {
    const { spawned, killed, spawner } = fakeSpawner(child);
    spawner.jobObjects = jobObjects;
    const lines: string[] = [];
    const stream = streamProcessWith(spawner);
    const options = { cwd: '/work/tree', onLine: (line: string) => lines.push(line) };
    return { spawned, killed, lines, stream, options };
  };

  it('hands over each line of stdout as it comes, without its line ending', async () => {
    const child = new FakeExitChild();
    const { lines, stream, options } = streamer(child);
    const done = stream('claude', ['-p'], { ...options, maxLineBytes: 100 });
    child.stdout.write('{"type":"system"}\n{"type":');
    await settle();
    assert.deepEqual(lines, ['{"type":"system"}']);
    child.stdout.write('"assistant"}\r\n\n');
    await settle();
    assert.deepEqual(lines, ['{"type":"system"}', '{"type":"assistant"}', '']);
    child.stderr.write('warning');
    child.close(0);
    assert.deepEqual(await done, { exitCode: 0, stderr: 'warning' });
  });

  it('hands over a last line that has no line ending when the process closes', async () => {
    const child = new FakeExitChild();
    const { lines, stream, options } = streamer(child);
    const done = stream('claude', [], { ...options, maxLineBytes: 100 });
    child.stdout.write('one\ntwo');
    await settle();
    child.close(1);
    assert.deepEqual(await done, { exitCode: 1, stderr: '' });
    assert.deepEqual(lines, ['one', 'two']);
  });

  it('keeps a character whose bytes arrive in two chunks', async () => {
    const child = new FakeExitChild();
    const { lines, stream, options } = streamer(child);
    const done = stream('claude', [], { ...options, maxLineBytes: 100 });
    const bytes = Buffer.from('é\n');
    child.stdout.write(bytes.subarray(0, 1));
    child.stdout.write(bytes.subarray(1));
    await settle();
    child.close(0);
    await done;
    assert.deepEqual(lines, ['é']);
  });

  it('has no total limit: many lines may pass 4 MiB together', async () => {
    const child = new FakeExitChild();
    const { killed, stream } = streamer(child);
    let count = 0;
    const done = stream('claude', [], {
      cwd: '/work/tree',
      maxLineBytes: 64 * 1024,
      onLine: () => {
        count += 1;
      },
    });
    const line = `${'x'.repeat(32 * 1024 - 1)}\n`;
    for (let i = 0; i < 160; i += 1) child.stdout.write(line);
    await settle();
    child.close(0);
    assert.equal((await done).killed, undefined);
    assert.equal(count, 160);
    assert.deepEqual(killed, []);
  });

  it('writes its input to stdin and closes it, asking for a pipe only then', async () => {
    const child = new FakeExitChild();
    const { spawned, stream, options } = streamer(child);
    let input = '';
    child.stdin.setEncoding('utf8').on('data', (chunk: string) => {
      input += chunk;
    });
    const ended = new Promise((resolve) => child.stdin.on('finish', resolve));
    const done = stream('claude', ['-p'], { ...options, maxLineBytes: 100, stdin: 'prompt ✓' });
    await ended;
    child.close(0);
    await done;
    assert.equal(input, 'prompt ✓');
    const plain = new FakeExitChild();
    const second = streamer(plain);
    const without = second.stream('git', [], { ...second.options, maxLineBytes: 100 });
    plain.close(0);
    await without;
    assert.deepEqual([spawned[0]?.stdin, second.spawned[0]?.stdin], [true, false]);
  });

  // claude may exit before reading its stdin (a refused argument); the write then fails with
  // EPIPE, which must not crash the engine.
  it('answers from how the process ended when its stdin cannot be written', async () => {
    const child = new FakeExitChild();
    const { stream, options } = streamer(child);
    const done = stream('claude', [], { ...options, maxLineBytes: 100, stdin: 'prompt' });
    child.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
    child.stderr.write('error: unknown option');
    child.close(1);
    assert.deepEqual(await done, { exitCode: 1, stderr: 'error: unknown option' });
  });

  describe('with a line limit', () => {
    it('kills the whole tree when one line passes it, and hands over none of that line', async () => {
      const child = new FakeExitChild(81);
      const { killed, lines, stream, options } = streamer(child);
      const done = stream('claude', [], { ...options, maxLineBytes: 8 });
      child.stdout.write('12345678\n1234');
      await settle();
      assert.deepEqual(killed, []);
      child.stdout.write('5');
      await settle();
      child.stdout.write('6789\n');
      await settle();
      child.close(0);
      assert.deepEqual(await done, { exitCode: null, stderr: '', killed: 'line-too-long' });
      assert.deepEqual(killed, [81]);
      assert.deepEqual(lines, ['12345678']);
      assert.ok(child.stdout.destroyed && child.stderr.destroyed, 'stops reading its output');
    });

    it('counts bytes, not characters, and not the line ending', async () => {
      const child = new FakeExitChild();
      const { lines, stream, options } = streamer(child);
      const done = stream('claude', [], { ...options, maxLineBytes: 4 });
      child.stdout.write('éé\r\nééé\n');
      await settle();
      child.close(0);
      assert.equal((await done).killed, 'line-too-long');
      assert.deepEqual(lines, ['éé']);
    });

    // The process has closed, so there is no tree to kill: its pid may already belong to another.
    it('counts a last line without a line ending too, and kills nothing once it has closed', async () => {
      const child = new FakeExitChild(82);
      const { killed, stream, options } = streamer(child);
      const done = stream('claude', [], { ...options, maxLineBytes: 4 });
      child.stdout.write('12345');
      await settle();
      child.close(0);
      assert.equal((await done).killed, 'line-too-long');
      assert.deepEqual(killed, []);
    });
  });

  it('counts the bytes of stderr, not its characters', async () => {
    const child = new FakeExitChild();
    const { stream, options } = streamer(child);
    const done = stream('claude', [], { ...options, maxLineBytes: 100, maxStderrBytes: 4 });
    child.stderr.write('éé');
    await settle();
    child.stderr.write('é');
    await settle();
    child.close(0);
    assert.deepEqual(await done, { exitCode: null, stderr: 'éé', killed: 'too-much-output' });
  });

  it('kills the whole tree when stderr passes its limit, keeping what came within it', async () => {
    const child = new FakeExitChild(83);
    const { killed, stream, options } = streamer(child);
    const done = stream('claude', [], { ...options, maxLineBytes: 100, maxStderrBytes: 4 });
    child.stderr.write('abcd');
    await settle();
    assert.deepEqual(killed, []);
    child.stderr.write('e');
    await settle();
    child.close(0);
    assert.deepEqual(await done, { exitCode: null, stderr: 'abcd', killed: 'too-much-output' });
    assert.deepEqual(killed, [83]);
  });

  it('kills the whole tree at the deadline and answers at once, as timed out', async () => {
    const child = new FakeExitChild(84);
    const { killed, stream, options } = streamer(child);
    const result = await stream('claude', [], { ...options, maxLineBytes: 100, timeoutMs: 5 });
    assert.deepEqual(result, { exitCode: null, stderr: '', killed: 'timed-out' });
    assert.deepEqual(killed, [84]);
  });

  // The brewer runner stops the attempt from a line (a mismatched init, maxDenials): the lines
  // after it in the same chunk must not be handed over.
  it('hands over no further line once the signal aborts, and answers as stopped', async () => {
    const child = new FakeExitChild(85);
    const { killed, stream } = streamer(child);
    const stop = new AbortController();
    const lines: string[] = [];
    const done = stream('claude', [], {
      cwd: '/work/tree',
      maxLineBytes: 100,
      signal: stop.signal,
      onLine: (line) => {
        lines.push(line);
        if (line === 'stop') stop.abort();
      },
    });
    child.stdout.write('a\nstop\nb\n');
    await settle();
    assert.deepEqual(await done, { exitCode: null, stderr: '', killed: 'stopped' });
    assert.deepEqual(lines, ['a', 'stop']);
    assert.deepEqual(killed, [85]);
  });

  // The brewer runner relies on the job: a stream must reach spawn as it was asked.
  it('starts the program with its arguments, directory, environment and Job Object', async () => {
    const child = new FakeExitChild();
    const asked: unknown[] = [];
    const stream = streamProcessWith({
      spawn: (file, args, options) => {
        asked.push({ file, args, ...options });
        return child;
      },
      killTree: () => {},
    });
    const done = stream('claude', ['-p'], {
      cwd: '/work/tree',
      env: { PATH: '/bin' },
      jobObject: true,
      maxLineBytes: 100,
      onLine: () => {},
    });
    child.close(0);
    await done;
    assert.deepEqual(asked, [
      {
        file: 'claude',
        args: ['-p'],
        cwd: '/work/tree',
        env: { PATH: '/bin' },
        jobObject: true,
        stdin: false,
      },
    ]);
  });

  it('sets the deadline on the given clock, kills only at it, and clears it once the process ended', async () => {
    const pending = new Map<number, () => void>();
    let next = 0;
    const timers: Timers = {
      set: (callback, ms) => {
        next += 1;
        pending.set(next, callback);
        assert.equal(ms, 60_000);
        return next;
      },
      clear: (timer) => {
        pending.delete(timer as number);
      },
    };
    const killed: number[] = [];
    const spawnerOf = (child: FakeExitChild): Spawner => ({
      spawn: () => child,
      killTree: (pid) => {
        killed.push(pid);
      },
    });
    const options = { cwd: '/work/tree', maxLineBytes: 100, timeoutMs: 60_000, onLine: () => {} };
    const ending = new FakeExitChild(86);
    const ended = streamProcessWith(spawnerOf(ending), timers)('claude', [], options);
    ending.close(0);
    await ended;
    assert.equal(pending.size, 0);
    const hanging = new FakeExitChild(87);
    const hung = streamProcessWith(spawnerOf(hanging), timers)('claude', [], options);
    assert.deepEqual(killed, []);
    for (const fire of pending.values()) fire();
    assert.deepEqual(await hung, { exitCode: null, stderr: '', killed: 'timed-out' });
    assert.deepEqual(killed, [87]);
  });

  it('kills a line without end while it is still being written, not only when the process closes', async () => {
    const child = new FakeExitChild(88);
    const { killed, stream, options } = streamer(child);
    const done = stream('claude', [], { ...options, maxLineBytes: 4 });
    child.stdout.write('123456');
    await settle();
    assert.deepEqual(killed, [88]);
    assert.equal((await done).killed, 'line-too-long');
  });

  // The CR of a CRLF may arrive in one chunk and its LF in the next.
  it('lets a line of exactly the limit through when its CR and LF arrive apart', async () => {
    const child = new FakeExitChild();
    const { killed, lines, stream, options } = streamer(child);
    const done = stream('claude', [], { ...options, maxLineBytes: 4 });
    child.stdout.write('abcd\r');
    await settle();
    child.stdout.write('\n');
    await settle();
    child.close(0);
    assert.deepEqual(await done, { exitCode: 0, stderr: '' });
    assert.deepEqual(lines, ['abcd']);
    assert.deepEqual(killed, []);
  });

  // A killed process still closes, with a line it had only begun; the caller already has its
  // answer and must not get a cut-off line after it.
  // The caller parses untrusted lines; a throw must not leave the tree running and the answer
  // unsettled, nor reach the engine as an uncaught exception.
  it('kills the whole tree and answers with the error when the caller throws on a line', async () => {
    const child = new FakeExitChild(90);
    const { killed, stream } = streamer(child);
    const lines: string[] = [];
    const done = stream('claude', [], {
      cwd: '/work/tree',
      maxLineBytes: 100,
      onLine: (line) => {
        lines.push(line);
        if (line === 'b') throw new Error('cannot read the line');
      },
    });
    child.stderr.write('warning\n');
    await settle();
    // Emitted here, so an error the runner let through lands in this test, not elsewhere.
    let escaped: unknown;
    try {
      child.stdout.emit('data', 'a\nb\nc\n');
    } catch (error) {
      escaped = error;
    }
    assert.equal(escaped, undefined, 'the error escaped the runner');
    child.close(null);
    assert.deepEqual(await done, { exitCode: null, stderr: 'warning\ncannot read the line' });
    assert.deepEqual(lines, ['a', 'b']);
    assert.deepEqual(killed, [90]);
  });

  it('hands over no half-written line when the process closes after it was stopped', async () => {
    const child = new FakeExitChild();
    const { lines, stream, options } = streamer(child);
    const stop = new AbortController();
    const done = stream('claude', [], { ...options, maxLineBytes: 100, signal: stop.signal });
    child.stdout.write('{"type":"assis');
    await settle();
    stop.abort();
    child.close(null);
    assert.equal((await done).killed, 'stopped');
    assert.deepEqual(lines, []);
  });

  it('starts nothing when the signal has already aborted', async () => {
    const { spawned, stream, options } = streamer();
    const result = await stream('claude', [], {
      ...options,
      maxLineBytes: 100,
      signal: AbortSignal.abort(),
    });
    assert.deepEqual(spawned, []);
    assert.deepEqual(result, { exitCode: null, stderr: '', killed: 'stopped' });
  });

  it('answers without an exit code, with the reason, when the program cannot start', async () => {
    const { stream, options } = streamer(new Error('spawn claude ENOENT'));
    const result = await stream('claude', [], { ...options, maxLineBytes: 100 });
    assert.deepEqual(result, { exitCode: null, stderr: 'spawn claude ENOENT' });
  });

  it('starts the file the spawner resolves the name to, and nothing when there is none', async () => {
    const child = new FakeExitChild();
    const started: string[] = [];
    const spawner: Spawner = {
      spawn: (file) => {
        started.push(file);
        return child;
      },
      killTree: () => {},
      resolve: (file) => (file === 'claude' ? 'C:\\tools\\claude.exe' : undefined),
    };
    const stream = streamProcessWith(spawner);
    const options = { cwd: '/work/tree', maxLineBytes: 100, onLine: () => {} };
    const done = stream('claude', [], options);
    child.close(0);
    assert.deepEqual(await done, { exitCode: 0, stderr: '' });
    assert.deepEqual(await stream('nope', [], options), {
      exitCode: null,
      stderr: 'nope: not found on PATH (ENOENT)',
    });
    assert.deepEqual(started, ['C:\\tools\\claude.exe']);
  });

  // A crash or the OOM killer on macOS and Linux: the runner did not send it, so it is no kill.
  it('answers with the signal that ended the process, when the runner did not end it', async () => {
    const child = new FakeExitChild();
    const { stream, options } = streamer(child);
    const done = stream('claude', [], { ...options, maxLineBytes: 100 });
    child.close(null, 'SIGKILL');
    assert.deepEqual(await done, { exitCode: null, stderr: '', signal: 'SIGKILL' });
  });

  it('answers without an exit code, with the reason, when the process fails', async () => {
    const child = new FakeExitChild();
    const { stream, options } = streamer(child);
    const done = stream('claude', [], { ...options, maxLineBytes: 100 });
    child.stderr.write('partial\n');
    await settle();
    child.emit('error', new Error('read EPIPE'));
    assert.deepEqual(await done, { exitCode: null, stderr: 'partial\nread EPIPE' });
  });

  // A program that runs without its prompt would answer something else.
  it('answers as not started, and ends the tree, when stdin was given but has no pipe', async () => {
    const child = new FakeExitChild(77);
    Object.assign(child, { stdin: null });
    const { killed, lines, stream, options } = streamer(child);
    const done = stream('claude', [], { ...options, maxLineBytes: 100, stdin: 'prompt' });
    child.stdout.write('{"type":"system"}\n');
    await settle();
    child.close(0);
    const result = await done;
    assert.equal(result.exitCode, null);
    assert.equal(result.killed, undefined);
    assert.match(result.stderr, /^claude: no pipe to its stdin/);
    assert.deepEqual(killed, [77]);
    assert.deepEqual(lines, []);
  });

  describe('in a Job Object', () => {
    const refusal = 'foedrum job object: PowerShell runs in ConstrainedLanguage mode\r\n';

    // Between the direct child's exit and the close of its pipes, a kill would use an exited pid,
    // which taskkill /T cannot follow to the grandchildren.
    it('starts nothing where the spawner holds jobs and none was asked for', async () => {
      const child = new FakeExitChild();
      const { spawned, stream, options } = streamer(child, true);
      const done = stream('claude', [], { ...options, maxLineBytes: 1000 });
      await settle();
      child.close(0);
      const result = await done;
      assert.deepEqual(spawned, []);
      assert.equal(result.exitCode, null);
      assert.equal(result.killed, undefined);
      assert.match(result.stderr, /^claude: streamProcess runs a program only in a Job Object/);
    });

    // Fail closed: the helper's refusal is not a line of the program's.
    it('answers as not started, and hands over no line, when the helper could not start it', async () => {
      const child = new FakeExitChild();
      const { lines, stream, options } = streamer(child, true);
      const done = stream('C:\\tools\\claude.exe', [], {
        ...options,
        maxLineBytes: 1000,
        jobObject: true,
      });
      child.stdout.write(`\uFEFF${refusal}`);
      await settle();
      child.close(125);
      assert.deepEqual(await done, {
        exitCode: null,
        stderr:
          'C:\\tools\\claude.exe: cannot run in a Job Object: PowerShell runs in ConstrainedLanguage mode',
      });
      assert.deepEqual(lines, []);
    });

    it("hands over a program's own first line that looks like the refusal once it ends otherwise", async () => {
      const child = new FakeExitChild();
      const { lines, stream, options } = streamer(child, true);
      const done = stream('claude', [], { ...options, maxLineBytes: 1000, jobObject: true });
      child.stdout.write(`${refusal}next\n`);
      await settle();
      child.close(0);
      assert.deepEqual(await done, { exitCode: 0, stderr: '' });
      assert.deepEqual(lines, [refusal.trimEnd(), 'next']);
    });

    it("hands over a program's only line that looks like the refusal when it ends otherwise", async () => {
      const child = new FakeExitChild();
      const { lines, stream, options } = streamer(child, true);
      const done = stream('claude', [], { ...options, maxLineBytes: 1000, jobObject: true });
      child.stdout.write(refusal);
      await settle();
      assert.deepEqual(lines, []);
      child.close(0);
      assert.deepEqual(await done, { exitCode: 0, stderr: '' });
      assert.deepEqual(lines, [refusal.trimEnd()]);
    });

    // Outside Windows no helper exists to refuse anything.
    it('hands over the first line at once when the spawner holds no job', async () => {
      const child = new FakeExitChild();
      const { lines, stream, options } = streamer(child, false);
      const done = stream('claude', [], { ...options, maxLineBytes: 1000, jobObject: true });
      child.stdout.write(refusal);
      await settle();
      assert.deepEqual(lines, [refusal.trimEnd()]);
      child.close(125);
      assert.deepEqual(await done, { exitCode: 125, stderr: '' });
    });

    it('hands over nothing after a held first line from which the caller stopped', async () => {
      const child = new FakeExitChild(89);
      const { killed, stream } = streamer(child, true);
      const stop = new AbortController();
      const lines: string[] = [];
      const done = stream('claude', [], {
        cwd: '/work/tree',
        maxLineBytes: 1000,
        jobObject: true,
        signal: stop.signal,
        onLine: (line) => {
          lines.push(line);
          stop.abort();
        },
      });
      child.stdout.write(`${refusal}next\n`);
      await settle();
      assert.deepEqual(await done, { exitCode: null, stderr: '', killed: 'stopped' });
      assert.deepEqual(lines, [refusal.trimEnd()]);
      assert.deepEqual(killed, [89]);
    });
  });
});

// A deadline left running keeps node alive after the process ended: the worktree cleanup would
// wait out git's 60 s, npm run check its 300 s.
describe('execProcessWith and its clock', () => {
  const fakeTimers = () => {
    const pending = new Map<number, number>();
    let next = 0;
    const timers: Timers = {
      set: (_callback, ms) => {
        next += 1;
        pending.set(next, ms);
        return next;
      },
      clear: (timer) => {
        pending.delete(timer as number);
      },
    };
    return { pending, timers };
  };

  it('sets the deadline on the given clock and clears it once the process has ended', async () => {
    const child = new FakeExitChild();
    const { pending, timers } = fakeTimers();
    const exec = execProcessWith(fakeSpawner(child).spawner, timers);
    const done = exec('git', ['fetch'], { cwd: '/work/tree', timeoutMs: 60_000 });
    assert.deepEqual([...pending.values()], [60_000]);
    child.close(0);
    await done;
    assert.equal(pending.size, 0);
  });

  it('sets no deadline without a timeout', async () => {
    const child = new FakeExitChild();
    const { pending, timers } = fakeTimers();
    const done = execProcessWith(fakeSpawner(child).spawner, timers)('git', [], {
      cwd: '/work/tree',
    });
    assert.equal(pending.size, 0);
    child.close(0);
    await done;
  });
});

describe('stopOnSignals', () => {
  const listening = () => {
    const handlers = new Map<string, () => void>();
    return {
      handlers,
      listen: (name: NodeJS.Signals, handler: () => void) => {
        handlers.set(name, handler);
      },
    };
  };

  it('listens for Ctrl+C, a closed terminal, a catchable kill and Ctrl+Break', () => {
    const { handlers, listen } = listening();
    stopOnSignals(listen);
    assert.deepEqual([...handlers.keys()].sort(), ['SIGBREAK', 'SIGHUP', 'SIGINT', 'SIGTERM']);
  });

  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const) {
    it(`aborts when ${name} comes`, () => {
      const { handlers, listen } = listening();
      const signal = stopOnSignals(listen);
      assert.equal(signal.aborted, false);
      handlers.get(name)?.();
      assert.equal(signal.aborted, true);
    });
  }
});

describe('runProcessThrough', () => {
  it('runs the program in the directory with the deadline and signal, output together', async () => {
    const calls: Parameters<ExecProcess>[] = [];
    const exec: ExecProcess = async (...call) => {
      calls.push(call);
      return { exitCode: null, stdout: 'a', stderr: 'b', output: 'ab', killed: 'timed-out' };
    };
    const signal = new AbortController().signal;
    const outcome = await runProcessThrough(exec)('node', ['x.ts'], '/work/tree', {
      timeoutMs: 5,
      signal,
      maxOutputBytes: 64,
    });
    assert.deepEqual(calls, [
      ['node', ['x.ts'], { cwd: '/work/tree', timeoutMs: 5, signal, maxOutputBytes: 64 }],
    ]);
    assert.deepEqual(outcome, { exitCode: null, output: 'ab', killed: 'timed-out' });
  });

  it('leaves out killed for a process that ended by itself', async () => {
    const exec: ExecProcess = async () => ({ exitCode: 0, stdout: 'a', stderr: '', output: 'a' });
    assert.deepEqual(await runProcessThrough(exec)('node', [], '/work/tree'), {
      exitCode: 0,
      output: 'a',
    });
  });
});

describe('whyKilled', () => {
  it('names the output limit, 4 MiB unless the caller gave another', () => {
    assert.equal(whyKilled('too-much-output', 1000), 'wrote more than 4 MiB of output');
    assert.equal(
      whyKilled('too-much-output', 1000, 512 * 1024 * 1024),
      'wrote more than 512 MiB of output',
    );
    assert.equal(whyKilled('too-much-output', 1000, 64 * 1024), 'wrote more than 64 KiB of output');
    assert.equal(whyKilled('too-much-output', 1000, 1500), 'wrote more than 1500 bytes of output');
  });
});

describe('belowNormalCommand (ADR 0413)', () => {
  const env = { PATH: '/usr/bin' };

  it('starts a program through nice -n 10 at the path it is given, with its arguments', () => {
    const git = spawnCommand('/usr/bin/git', ['status', '--short'], 'linux', env);
    assert.deepEqual(belowNormalCommand(git, '/usr/bin/nice'), {
      file: '/usr/bin/nice',
      args: ['-n', '10', '/usr/bin/git', 'status', '--short'],
      shell: false,
      env,
    });
  });

  it("starts a command line through nice -n 10 and the shell, without a shell of nice's own", () => {
    const line = shellCommand('npm test -- --reporter tap', 'darwin', env);
    assert.deepEqual(belowNormalCommand(line, '/bin/nice'), {
      file: '/bin/nice',
      args: ['-n', '10', '/bin/sh', '-c', 'npm test -- --reporter tap'],
      shell: false,
      env,
    });
  });

  it("looks nice up in the command's environment, and starts nothing without it", () => {
    const git = spawnCommand('/usr/bin/git', ['status'], 'linux', env);
    const asked: NodeJS.ProcessEnv[] = [];
    const missing = (found: NodeJS.ProcessEnv) => {
      asked.push(found);
      return undefined;
    };
    assert.throws(() => nicedCommand(git, missing), /^Error: nice: not found on PATH \(ENOENT\)$/);
    assert.deepEqual(asked, [env]);
    assert.deepEqual(nicedCommand(git, () => '/opt/bin/nice').args, [
      '-n',
      '10',
      '/usr/bin/git',
      'status',
    ]);
  });
});

describe('startCommand (ADR 0413)', () => {
  const env = { PATH: '/usr/bin' };
  const line = shellCommand('npm test', 'linux', env);
  // Records each lookup of nice, and finds it at /usr/bin/nice.
  const finder = () => {
    const asked: NodeJS.ProcessEnv[] = [];
    return {
      asked,
      findNice: (found: NodeJS.ProcessEnv) => {
        asked.push(found);
        return '/usr/bin/nice';
      },
    };
  };

  it('starts a command line below normal through nice and its shell outside Windows, with or without a Job Object', () => {
    for (const jobObject of [true, false]) {
      const { asked, findNice } = finder();
      const options = { cwd: '/work/tree', jobObject, belowNormal: true };
      assert.deepEqual(startCommand(line, options, 'linux', findNice), {
        file: '/usr/bin/nice',
        args: ['-n', '10', '/bin/sh', '-c', 'npm test'],
        shell: false,
        env,
        cwd: '/work/tree',
      });
      assert.deepEqual(asked, [env]);
    }
  });

  it('starts it as it is outside Windows without below normal, looking nothing up', () => {
    const { asked, findNice } = finder();
    const options = { cwd: '/work/tree', jobObject: true, belowNormal: false };
    assert.deepEqual(startCommand(line, options, 'darwin', findNice), {
      ...line,
      cwd: '/work/tree',
    });
    assert.deepEqual(asked, []);
  });

  it("starts it through the Job Object's helper on Windows, which creates it below normal when asked", () => {
    const { asked, findNice } = finder();
    const command = shellCommand('npm test', 'win32', { SystemRoot: 'C:\\Windows' });
    for (const belowNormal of [true, false]) {
      assert.deepEqual(
        startCommand(
          command,
          { cwd: 'D:\\work\\tree', jobObject: true, belowNormal },
          'win32',
          findNice,
        ),
        jobObjectCommand(command, 'D:\\work\\tree', { belowNormal }),
      );
    }
    assert.deepEqual(asked, []);
  });

  it("takes the spawner's options as they are, with no Job Object and no below normal when they say nothing", () => {
    const { asked, findNice } = finder();
    const command = shellCommand('npm test', 'win32', { SystemRoot: 'C:\\Windows' });
    assert.deepEqual(startCommand(command, { cwd: 'D:\\work\\tree' }, 'win32', findNice), {
      ...command,
      cwd: 'D:\\work\\tree',
    });
    assert.deepEqual(startCommand(line, { cwd: '/work/tree' }, 'linux', findNice), {
      ...line,
      cwd: '/work/tree',
    });
    assert.deepEqual(asked, []);
  });

  it('starts it as it is on Windows without a Job Object, never through nice', () => {
    const { asked, findNice } = finder();
    const command = shellCommand('npm test', 'win32', { SystemRoot: 'C:\\Windows' });
    const options = { cwd: 'D:\\work\\tree', jobObject: false, belowNormal: true };
    assert.deepEqual(startCommand(command, options, 'win32', findNice), {
      ...command,
      cwd: 'D:\\work\\tree',
    });
    assert.deepEqual(asked, []);
  });
});

// What the real spawner gives node's `spawn`, as data, so no program starts.
describe('nodeSpawnOptions', () => {
  const start = {
    file: '/usr/bin/git',
    args: ['status'],
    shell: false as const,
    env: { PATH: '/usr/bin', FOEDRUM_START: 'start' },
    cwd: '/work/started',
  };

  it('gives node the started command folder, environment and shell', () => {
    const options = nodeSpawnOptions(start, {}, 'linux');
    assert.equal(options.cwd, '/work/started');
    assert.deepEqual(options.env, { PATH: '/usr/bin', FOEDRUM_START: 'start' });
    assert.equal(options.shell, false);
    const shelled = nodeSpawnOptions({ ...start, shell: '/bin/sh' }, {}, 'linux');
    assert.equal(shelled.shell, '/bin/sh');
  });

  it('pipes output, and stdin only when asked, for a program the runner reads', () => {
    assert.deepEqual(nodeSpawnOptions(start, {}, 'linux').stdio, ['ignore', 'pipe', 'pipe']);
    assert.deepEqual(nodeSpawnOptions(start, { stdin: true }, 'linux').stdio, [
      'pipe',
      'pipe',
      'pipe',
    ]);
  });

  it('adds the extra pipes after the first three', () => {
    assert.deepEqual(nodeSpawnOptions(start, { pipes: 2 }, 'linux').stdio, [
      'ignore',
      'pipe',
      'pipe',
      'pipe',
      'pipe',
    ]);
  });

  it('hides the window of a program the runner reads', () => {
    assert.equal(nodeSpawnOptions(start, {}, 'win32').windowsHide, true);
    assert.equal(nodeSpawnOptions(start, { stdin: true, pipes: 1 }, 'win32').windowsHide, true);
  });

  it('gives a launch the ignored stdio it asked for, and leaves its window showing', () => {
    const options = nodeSpawnOptions(start, { stdio: 'ignore', detached: true }, 'win32');
    assert.equal(options.stdio, 'ignore');
    assert.equal(options.windowsHide, false);
  });

  it('gives the foreground the inherited stdio it asked for, and leaves its window showing', () => {
    const options = nodeSpawnOptions(start, { stdio: 'inherit', detached: false }, 'win32');
    assert.equal(options.stdio, 'inherit');
    assert.equal(options.windowsHide, false);
  });

  it('detaches when asked to, on every platform', () => {
    for (const platform of ['win32', 'linux', 'darwin'] as const) {
      assert.equal(nodeSpawnOptions(start, { detached: true }, platform).detached, true);
    }
  });

  it('keeps a program in our process group when it asked not to be detached, on every platform', () => {
    for (const platform of ['win32', 'linux', 'darwin'] as const) {
      assert.equal(nodeSpawnOptions(start, { detached: false }, platform).detached, false);
    }
  });

  it('leaves detaching to the kill options when it asked nothing: its own group outside Windows only', () => {
    assert.equal(nodeSpawnOptions(start, {}, 'linux').detached, true);
    assert.equal(nodeSpawnOptions(start, {}, 'darwin').detached, true);
    assert.equal(nodeSpawnOptions(start, {}, 'win32').detached, false);
  });
});

describe('spawnCommand', () => {
  const env = { PATH: 'C:\\nodejs', SystemRoot: 'D:\\WINDOWS' };
  // cmd.exe by its full path, never through ComSpec or a lookup that could find a planted one.
  const cmd = 'D:\\WINDOWS\\System32\\cmd.exe';
  // cmd.exe then also skips the working directory when the .cmd file runs a bare `node`.
  const shellEnv = { ...env, NoDefaultCurrentDirectoryInExePath: '1' };

  it('starts a program directly, without a shell, in the environment it was given', () => {
    assert.deepEqual(spawnCommand('/usr/bin/git', ['--version'], 'linux', env), {
      file: '/usr/bin/git',
      args: ['--version'],
      shell: false,
      env,
    });
    assert.deepEqual(spawnCommand('C:\\Git\\cmd\\git.exe', ['--version'], 'win32', env), {
      file: 'C:\\Git\\cmd\\git.exe',
      args: ['--version'],
      shell: false,
      env,
    });
  });

  it('starts a .cmd or .bat file on Windows through cmd.exe, every part quoted', () => {
    // npm.cmd and npm's claude.cmd cannot start without a shell (architecture §13).
    const npm = 'C:\\Program Files\\nodejs\\npm.cmd';
    assert.deepEqual(spawnCommand(npm, ['--version'], 'win32', env), {
      file: '"C:\\Program Files\\nodejs\\npm.cmd" "--version"',
      args: [],
      shell: cmd,
      env: shellEnv,
    });
    assert.deepEqual(spawnCommand('C:\\tools\\RUN.BAT', [], 'win32', env), {
      file: '"C:\\tools\\RUN.BAT"',
      args: [],
      shell: cmd,
      env: shellEnv,
    });
  });

  it('reads SystemRoot whatever the case of its name, as Windows does', () => {
    // Git Bash exports it as SYSTEMROOT; a copied environment keeps that spelling.
    assert.equal(
      spawnCommand('C:\\tools\\run.cmd', [], 'win32', { SYSTEMROOT: 'D:\\Windows' }).shell,
      'D:\\Windows\\System32\\cmd.exe',
    );
  });

  it('finds cmd.exe in C:\\Windows when SystemRoot is not set', () => {
    assert.equal(
      spawnCommand('C:\\tools\\run.cmd', [], 'win32', { PATH: 'C:\\nodejs' }).shell,
      'C:\\Windows\\System32\\cmd.exe',
    );
  });

  it('starts a .cmd file elsewhere as any other file', () => {
    assert.deepEqual(spawnCommand('/opt/tools/run.cmd', ['a'], 'darwin', env), {
      file: '/opt/tools/run.cmd',
      args: ['a'],
      shell: false,
      env,
    });
  });

  it('refuses an argument cmd.exe would read as syntax', () => {
    assert.throws(
      () => spawnCommand('C:\\nodejs\\npm.cmd', ['a & calc'], 'win32'),
      /argument 1 "a & calc" cannot go through the Windows shell/,
    );
  });
});

describe('shellCommand', () => {
  const env = { PATH: 'C:\\nodejs', SystemRoot: 'D:\\WINDOWS' };

  it('runs a command line through /bin/sh outside Windows', () => {
    for (const platform of ['linux', 'darwin'] as const) {
      assert.deepEqual(shellCommand('npm test -- --reporter tap', platform, env), {
        file: 'npm test -- --reporter tap',
        args: [],
        shell: '/bin/sh',
        env,
      });
    }
  });

  it('runs a command line through cmd.exe by its full path on Windows, never from the working directory', () => {
    assert.deepEqual(shellCommand('gradlew.bat test', 'win32', env), {
      file: 'gradlew.bat test',
      args: [],
      shell: 'D:\\WINDOWS\\System32\\cmd.exe',
      env: { ...env, NoDefaultCurrentDirectoryInExePath: '1' },
    });
    assert.equal(
      shellCommand('npm test', 'win32', { PATH: 'C:\\nodejs' }).shell,
      'C:\\Windows\\System32\\cmd.exe',
    );
  });

  it('refuses a line break, which would end the command early', () => {
    assert.throws(() => shellCommand('npm test\nrm -rf /', 'linux', env), /one line/);
    assert.throws(() => shellCommand('npm test\r\ncalc', 'win32', env), /one line/);
  });
});

// The real spawner is what every runner starts through: its kill is the tree kill, and its lookup
// never takes a repository's own git from the working directory or a relative PATH folder (#12).
describe('processSpawner', () => {
  let dir: TempDir;
  const home = process.cwd();
  beforeEach(() => {
    dir = makeTempDir('spawner');
  });
  afterEach(() => {
    process.chdir(home);
    dir.remove();
  });

  it('kills a tree with killProcessTree', () => {
    assert.equal(processSpawner.killTree, killProcessTree);
  });

  it('runs the git on an absolute PATH folder, not a git.exe or git.com planted in the working directory or a relative PATH folder', () => {
    // The working directory and a folder below it each hold a planted git, so `.` and `repo`
    // each point at one.
    const bin = join(dir.path, 'bin');
    mkdirSync(join(dir.path, 'repo'));
    mkdirSync(bin);
    for (const folder of [dir.path, join(dir.path, 'repo')]) {
      for (const name of ['git', 'git.exe', 'git.com']) {
        writeFileSync(join(folder, name), '');
        chmodSync(join(folder, name), 0o755);
      }
    }
    const installed = join(bin, process.platform === 'win32' ? 'git.exe' : 'git');
    writeFileSync(installed, '');
    chmodSync(installed, 0o755);
    process.chdir(dir.path);
    for (const PATH of [bin, `.${delimiter}${bin}`, `repo${delimiter}${bin}`]) {
      const env = { PATH, PATHEXT: '.COM;.EXE' };
      assert.equal(processSpawner.resolve?.('git', env), installed, PATH);
    }
  });
});
