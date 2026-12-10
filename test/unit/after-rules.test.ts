// A repository's afterRules (ADR 1190b): the command line foedrum.jsonc names runs in the worktree
// it is given, as a repository's setup runs, and says on native Windows that no sandbox held it.
// A fake process runner: no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { runAfterRules } from '../../src/checks/setup.ts';
import type { ExecOptions, ExecProcess, ExecResult } from '../../src/platform/processes.ts';
import type { RepositorySetup } from '../../src/schemas/brewery-config.ts';

const worktree = join('/work', 'acme.web', 'attempts', '12-1', 'rules', '1');
const now = new Date('2026-10-17T12:00:00.000Z');
const deadlineAt = '2026-10-17T12:30:00.000Z';
const env = { PATH: '/usr/bin', npm_config_ignore_scripts: 'true' };

type Call = { file: string; args: readonly string[]; options: ExecOptions };
type Script = Partial<ExecResult> | 'hang';

/** A process runner that answers as scripted and records each call. */
const fakeExec = (script: Script = {}) => {
  const seen: Call[] = [];
  const exec: ExecProcess = (file, args, options) => {
    seen.push({ file, args, options });
    if (script === 'hang') {
      return new Promise((done) => {
        const stopped = () =>
          done({ exitCode: null, stdout: '', stderr: '', output: '', killed: 'stopped' });
        if (options.signal?.aborted) stopped();
        else options.signal?.addEventListener('abort', stopped);
      });
    }
    const output = script.output ?? '';
    return Promise.resolve({ exitCode: 0, stdout: output, stderr: '', output, ...script });
  };
  return { seen, exec };
};

const afterRules = (fields: Partial<RepositorySetup> = {}): RepositorySetup => ({
  command: 'npm run rules:write',
  timeout: '5m',
  ...fields,
});

const run = async ({
  rules = afterRules(),
  script = {} as Script,
  platform = 'linux' as NodeJS.Platform,
  cwd = worktree,
  clock = () => now,
  signal = new AbortController().signal,
  deadline = deadlineAt,
} = {}) => {
  const { seen, exec } = fakeExec(script);
  const end = await runAfterRules(exec, rules, {
    cwd,
    env,
    deadlineAt: deadline,
    now: clock,
    signal,
    platform,
  });
  return { seen, end };
};

describe('runAfterRules (ADR 1190b)', () => {
  it('runs the command line once, through a shell in a Job Object, in the worktree it is given', async () => {
    const { seen } = await run();
    assert.equal(seen.length, 1);
    const [call] = seen;
    assert.equal(call?.file, 'npm run rules:write');
    assert.deepEqual(call?.args, []);
    assert.equal(call?.options.cwd, worktree);
    assert.equal(call?.options.shell, true);
    assert.equal(call?.options.jobObject, true);
  });

  it('runs it in the worktree of each call, never in one it ran in before', async () => {
    const other = join('/work', 'acme.web', 'attempts', '13-1', 'rules', '1');
    const first = await run({ cwd: worktree });
    const second = await run({ cwd: other });
    assert.equal(first.seen[0]?.options.cwd, worktree);
    assert.equal(second.seen[0]?.options.cwd, other);
  });

  it('starts it with the environment it is given', async () => {
    const { seen } = await run();
    assert.deepEqual(seen[0]?.options.env, env);
  });

  it('gives it its own timeout when that is sooner than the deadline', async () => {
    const { seen } = await run({ rules: afterRules({ timeout: '5m' }) });
    assert.equal(seen[0]?.options.timeoutMs, 5 * 60_000);
  });

  it('gives it what is left until ten seconds before the deadline when that is sooner than its timeout', async () => {
    const { seen } = await run({ rules: afterRules({ timeout: '1h' }) });
    assert.equal(seen[0]?.options.timeoutMs, 30 * 60_000 - 10_000);
  });

  it('runs the command line for the platform', async () => {
    const rules = afterRules({
      command: { run: 'npm run rules:write', windows: 'npm.cmd run rules:write' },
    });
    const onWindows = await run({ rules, platform: 'win32' });
    assert.equal(onWindows.seen[0]?.file, 'npm.cmd run rules:write');
    const onLinux = await run({ rules, platform: 'linux' });
    assert.equal(onLinux.seen[0]?.file, 'npm run rules:write');
  });

  it('says it ran unsandboxed on native Windows', async () => {
    const { end } = await run({ platform: 'win32' });
    assert.equal(end.unsandboxed, true);
  });

  it('says nothing of a missing sandbox on Linux and macOS, where the check sandbox holds it', async () => {
    for (const platform of ['linux', 'darwin'] as const) {
      const { end } = await run({ platform });
      assert.equal(end.unsandboxed, false, platform);
    }
  });

  it('hands back how the line ended: its exit code and output, and the time the clock gave it', async () => {
    let reads = 0;
    const clock = () => new Date(now.getTime() + 12_000 * reads++);
    const { end } = await run({ script: { exitCode: 3, output: 'rules:write failed\n' }, clock });
    assert.equal(end.exitCode, 3);
    assert.equal(end.output, 'rules:write failed\n');
    assert.equal(end.durationMs, 12_000);
  });

  it('hands back a line killed at its timeout as killed, not as a throw', async () => {
    const { end } = await run({ script: { exitCode: null, killed: 'timed-out' } });
    assert.equal(end.killed, 'timed-out');
    assert.equal(end.exitCode, null);
  });

  it('kills the line when the engine stops', async () => {
    const stop = new AbortController();
    const running = run({ script: 'hang', signal: stop.signal });
    stop.abort();
    const { end } = await running;
    assert.equal(end.killed, 'stopped');
  });
});
