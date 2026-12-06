// What counts as a full commit for the test map's memo, and what it shares (ADR 1390c).

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { testMaps } from '../../src/checks/test-map.ts';
import type { Git } from '../../src/workspace/git.ts';

const FULL = 'a'.repeat(40);

/** git in the clone with no map at any commit, and the commands it ran in `calls`. */
const emptyGit = (hold?: Promise<void>) => {
  const calls: string[] = [];
  const git: Git = async (_cwd, args) => {
    calls.push(args[0] ?? '');
    await hold;
    return { code: 0, stdout: '', stderr: '' };
  };
  const read = testMaps({
    git,
    clone: (repo) => join('/work', repo, 'clone.git'),
    keptIn: () => 'repo',
    brewery: () => undefined,
  });
  return { read, calls };
};

describe('testMaps: only a whole sha is a full commit (ADR 1390c)', () => {
  it('reads again a name that holds 40 hex characters but is no sha', async () => {
    const { read, calls } = emptyGit();
    const name = `refs/heads/x-${FULL}`;
    await read('Acme/Web', name);
    await read('Acme/Web', name);
    assert.deepEqual(calls, ['ls-tree', 'ls-tree']);
  });

  it('reads again a string of 41 hex characters', async () => {
    const { read, calls } = emptyGit();
    await read('Acme/Web', `${FULL}a`);
    await read('Acme/Web', `${FULL}a`);
    assert.deepEqual(calls, ['ls-tree', 'ls-tree']);
  });

  it('keeps the same 40 hex characters as a sha', async () => {
    const { read, calls } = emptyGit();
    await read('Acme/Web', FULL);
    await read('Acme/Web', FULL);
    assert.deepEqual(calls, ['ls-tree']);
  });
});

describe('testMaps: reads at one commit that overlap (ADR 1390c)', () => {
  it('starts git for each of two reads at one full commit that run at the same time', async () => {
    let release: () => void = () => undefined;
    const { read, calls } = emptyGit(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    const both = Promise.all([read('Acme/Web', FULL), read('Acme/Web', FULL)]);
    release();
    await both;
    assert.deepEqual(calls, ['ls-tree', 'ls-tree']);
    await read('Acme/Web', FULL);
    assert.deepEqual(calls, ['ls-tree', 'ls-tree']);
  });
});
