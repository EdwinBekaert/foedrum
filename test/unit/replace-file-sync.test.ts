// replaceFileSync is replaceFile for a caller that cannot wait (#1758): the same errors retried, the
// same growing delay, with the thread blocked between the tries.

import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { replaceFileSync } from '../../src/platform/replace-file.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const failing = (code: string) => Object.assign(new Error(code), { code });

/** A rename that fails with `codes` in turn, then succeeds; records calls and sleeps. */
const scripted = (codes: string[]) => {
  const calls: [string, string][] = [];
  const sleeps: number[] = [];
  const rename = (from: string, to: string): void => {
    calls.push([from, to]);
    const code = codes.shift();
    if (code !== undefined) throw failing(code);
  };
  const sleep = (ms: number): void => {
    sleeps.push(ms);
  };
  return { calls, sleeps, rename, sleep };
};

describe('replaceFileSync (#1758)', () => {
  let dir: TempDir;
  beforeEach(() => {
    dir = makeTempDir('replace-file-sync');
  });
  afterEach(() => dir.remove());

  it('renames a file over another', () => {
    const from = join(dir.path, 'new');
    const to = join(dir.path, 'old');
    writeFileSync(from, 'new\n');
    writeFileSync(to, 'old\n');
    replaceFileSync(from, to);
    assert.equal(readFileSync(to, 'utf8'), 'new\n');
  });

  for (const code of ['EPERM', 'EBUSY', 'EACCES']) {
    it(`retries ${code} with a growing delay`, () => {
      const s = scripted([code, code]);
      replaceFileSync('a', 'b', { rename: s.rename, sleep: s.sleep, delayMs: 10 });
      assert.equal(s.calls.length, 3);
      assert.deepEqual(s.sleeps, [10, 20]);
    });
  }

  it('gives up after the last attempt with the last error', () => {
    const s = scripted(['EBUSY', 'EBUSY', 'EBUSY']);
    assert.throws(
      () => replaceFileSync('a', 'b', { rename: s.rename, sleep: s.sleep, attempts: 3 }),
      /EBUSY/,
    );
    assert.equal(s.calls.length, 3);
  });

  it('does not retry other errors', () => {
    const s = scripted(['ENOENT']);
    assert.throws(() => replaceFileSync('a', 'b', { rename: s.rename, sleep: s.sleep }), /ENOENT/);
    assert.equal(s.calls.length, 1);
  });

  it('waits on the thread by default between two tries', () => {
    const s = scripted(['EBUSY']);
    const from = Date.now();
    replaceFileSync('a', 'b', { rename: s.rename, delayMs: 30 });
    assert.equal(s.calls.length, 2);
    assert.ok(Date.now() - from >= 25);
  });
});
