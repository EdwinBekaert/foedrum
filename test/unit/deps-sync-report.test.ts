// What `npm run deps:sync` prints (ADR 0021), with fake files and a fake process runner: the prefix
// on each line syncDeps returns, and the one line a failure prints. The script's own main block only
// prints these lines; deps-sync-shell.test.ts holds what syncDeps decides.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { type ReadText, syncReport } from '../../scripts/deps-sync.ts';
import type { RunProcess } from '../../scripts/process-runner.ts';

const root = join('/work', 'tree');
const execPath = '/usr/local/bin/node';
const npmCli = '/usr/local/lib/node_modules/npm/bin/npm-cli.js';
const env = { npm_execpath: npmCli };

const zod = { version: '4.6.5', integrity: 'sha512-z' };
const lock = JSON.stringify({ packages: { '': {}, 'node_modules/zod': zod } });
const installed = JSON.stringify({ packages: { 'node_modules/zod': zod } });

// A checkout at `root` whose node_modules holds no record of an install, or the matching one.
const checkout = (upToDate: boolean): ReadText => {
  const contents = new Map<string, string>([
    [join(root, 'package.json'), '{}'],
    [join(root, 'package-lock.json'), lock],
  ]);
  if (upToDate) contents.set(join(root, 'node_modules', '.package-lock.json'), installed);
  return async (path) => contents.get(path);
};

describe('syncReport', () => {
  it('prefixes the line of a failed npm ci with deps:sync: and keeps its output behind it', async () => {
    const runProcess: RunProcess = async () => ({ exitCode: 3, output: 'npm error code EBUSY\n' });
    const lines = await syncReport(root, env, execPath, runProcess, checkout(false));
    assert.equal(lines.length, 1);
    assert.match(
      lines[0] ?? '',
      /^deps:sync: node_modules is out of date with package-lock\.json \(.+\); npm ci failed \(exit 3\), run it yourself:\nnpm error code EBUSY$/,
    );
  });

  it('prefixes the line of a successful npm ci', async () => {
    const runProcess: RunProcess = async () => ({ exitCode: 0, output: 'added 1 package\n' });
    const lines = await syncReport(root, env, execPath, runProcess, checkout(false));
    assert.equal(lines.length, 1);
    assert.match(
      lines[0] ?? '',
      /^deps:sync: node_modules was out of date with package-lock\.json \(.+\); ran npm ci$/,
    );
  });

  it('prints nothing, and runs nothing, when node_modules matches', async () => {
    const calls: string[] = [];
    const runProcess: RunProcess = async (file) => {
      calls.push(file);
      return { exitCode: 0, output: '' };
    };
    assert.deepEqual(await syncReport(root, env, execPath, runProcess, checkout(true)), []);
    assert.deepEqual(calls, []);
  });

  it('prints one deps:sync failed: line when the runner throws, and does not reject', async () => {
    const runProcess: RunProcess = async () => {
      throw new Error('spawn exploded');
    };
    assert.deepEqual(await syncReport(root, env, execPath, runProcess, checkout(false)), [
      'deps:sync failed: Error: spawn exploded',
    ]);
  });

  it('prints one deps:sync failed: line when a file cannot be read, and does not reject', async () => {
    const read: ReadText = async () => {
      throw new Error('EIO');
    };
    const runProcess: RunProcess = async () => ({ exitCode: 0, output: '' });
    assert.deepEqual(await syncReport(root, env, execPath, runProcess, read), [
      'deps:sync failed: Error: EIO',
    ]);
  });
});
