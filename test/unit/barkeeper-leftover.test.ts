// A session folder left behind that cannot be removed, as when another process holds a file in it.
// git is a fake: no process starts.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { repoFolder } from '../../src/workspace/attempt-worktrees.ts';
import { openSessionFolder } from '../../src/workspace/barkeeper-checkouts.ts';
import { runGitWith } from '../../src/workspace/git.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const opened: TempDir[] = [];
afterEach(() => {
  for (const each of opened.splice(0)) each.remove();
});

describe("a session folder left behind that cannot be removed, at the next Barkeeper's session", () => {
  it('is named in one line and stays for a later start, while the others go', async () => {
    const dir = makeTempDir('barkeeper-leftover');
    opened.push(dir);
    const [held, free] = ['held', 'free'].map((name) => join(dir.path, 'barkeeper', name));
    assert.ok(held !== undefined && free !== undefined);
    for (const folder of [held, free]) {
      mkdirSync(join(folder, repoFolder('acme/web')), { recursive: true });
    }
    let busy = true;
    const exec: ExecProcess = async (_file, args) => {
      if (busy && args.includes(join(held, repoFolder('acme/web')))) {
        throw new Error('EBUSY: resource busy or locked\nsecond line');
      }
      return { exitCode: 0, stdout: '', stderr: '', output: '' };
    };
    const open = async (): Promise<string[]> => {
      const folder = await openSessionFolder(runGitWith(exec), dir.path, [
        { repo: 'acme/web', clone: dir.path, base: 'refs/remotes/origin/main' },
      ]);
      const told: string[] = [];
      await folder.addCheckouts(new AbortController().signal, (line) => told.push(line));
      await folder.remove();
      return told;
    };

    assert.deepEqual(await open(), [
      `cannot remove ${held}, left by an earlier session: EBUSY: resource busy or locked`,
    ]);
    assert.deepEqual([existsSync(held), existsSync(free)], [true, false]);

    busy = false;
    assert.deepEqual(await open(), []);
    assert.equal(existsSync(held), false);
  });
});

describe("what an earlier session left, at the next Barkeeper's session", () => {
  it('goes with its lock file', async () => {
    const dir = makeTempDir('barkeeper-leftover');
    opened.push(dir);
    const root = join(dir.path, 'barkeeper');
    mkdirSync(join(root, 'earlier'), { recursive: true });
    writeFileSync(join(root, 'earlier.lock'), '');
    const exec: ExecProcess = async () => ({ exitCode: 0, stdout: '', stderr: '', output: '' });
    const folder = await openSessionFolder(runGitWith(exec), dir.path, []);
    await folder.remove();
    assert.deepEqual(readdirSync(root), []);
  });
});
