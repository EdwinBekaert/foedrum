// What the deps:sync script does only when it is the file run (ADR 0021), with fake files, a fake
// process runner and a fake stop signal: the wiring the main block would otherwise hold.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { printSyncWhenMain, type ReadText } from '../../scripts/deps-sync.ts';
import type { RunProcess } from '../../scripts/process-runner.ts';

const root = join('/work', 'tree');
const execPath = '/usr/local/bin/node';
const env = { npm_execpath: '/usr/local/lib/node_modules/npm/bin/npm-cli.js' };

const zod = { version: '4.6.5', integrity: 'sha512-z' };
const lock = JSON.stringify({ packages: { '': {}, 'node_modules/zod': zod } });

// A checkout at `root` whose node_modules holds no record of an install.
const stale: ReadText = async (path) =>
  new Map([
    [join(root, 'package.json'), '{}'],
    [join(root, 'package-lock.json'), lock],
  ]).get(path);

describe('printSyncWhenMain', () => {
  it('prints each line of the report, and passes the stop signal to the runner', async () => {
    const stop = new AbortController().signal;
    const signals: (AbortSignal | undefined)[] = [];
    const runProcess: RunProcess = async (_file, _args, _cwd, options) => {
      signals.push(options?.signal);
      return { exitCode: 0, output: '' };
    };
    const printed: string[] = [];
    await printSyncWhenMain(
      true,
      root,
      env,
      execPath,
      runProcess,
      stale,
      () => stop,
      (line) => printed.push(line),
    );
    assert.equal(printed.length, 1);
    assert.match(printed[0] ?? '', /^deps:sync: node_modules was out of date .*; ran npm ci$/);
    assert.deepEqual(signals, [stop]);
  });

  it('prints one deps:sync failed: line when the stop signal cannot be made, and does not reject', async () => {
    const runProcess: RunProcess = async () => ({ exitCode: 0, output: '' });
    const printed: string[] = [];
    await printSyncWhenMain(
      true,
      root,
      env,
      execPath,
      runProcess,
      stale,
      () => {
        throw new Error('no signals here');
      },
      (line) => printed.push(line),
    );
    assert.deepEqual(printed, ['deps:sync failed: Error: no signals here']);
  });

  it('reads, runs, prints and installs nothing when the file is only imported', async () => {
    const calls: string[] = [];
    const runProcess: RunProcess = async () => {
      calls.push('run');
      return { exitCode: 0, output: '' };
    };
    const read: ReadText = async (path) => {
      calls.push(`read ${path}`);
      return stale(path);
    };
    await printSyncWhenMain(
      false,
      root,
      env,
      execPath,
      runProcess,
      read,
      () => {
        calls.push('stop');
        return new AbortController().signal;
      },
      (line) => calls.push(`print ${line}`),
    );
    assert.deepEqual(calls, []);
  });
});
