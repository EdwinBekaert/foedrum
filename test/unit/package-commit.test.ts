// The commit a package was built from: what the build writes into dist/commit.json and what the
// package's own reader gives back. Real files in a scratch folder; no process starts.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { writePackageCommit } from '../../scripts/package-commit.ts';
import { packageCommit } from '../../src/cli/package-behind.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const COMMIT = 'a1'.repeat(20);

describe('the commit an installed package was built from', () => {
  let root: TempDir;
  beforeEach(() => {
    root = makeTempDir('package-commit');
    mkdirSync(join(root.path, 'dist', 'cli'), { recursive: true });
  });
  afterEach(() => root.remove());

  /** What the package in `root` reads, from where its emitted reader lies. */
  const read = () =>
    packageCommit(pathToFileURL(join(root.path, 'dist', 'cli', 'package-behind.js')).href);

  it('a package names the commit it was built from', () => {
    writePackageCommit(root.path, COMMIT);
    const file = join(root.path, 'dist', 'commit.json');
    assert.ok(existsSync(file), 'no dist/commit.json was written');
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { commit: COMMIT });
    assert.equal(read(), COMMIT);
  });

  it('reads no commit in a package with no commit file', () => {
    assert.equal(read(), undefined);
  });

  for (const [what, text] of [
    ['a commit of 39 characters', JSON.stringify({ commit: COMMIT.slice(1) })],
    ['a commit of 41 characters', JSON.stringify({ commit: `${COMMIT}a` })],
    ['a character that is not hex', JSON.stringify({ commit: `g${COMMIT.slice(1)}` })],
    ['a path after the commit', JSON.stringify({ commit: `${COMMIT}/../../releases` })],
    ['text before the commit', JSON.stringify({ commit: `main...${COMMIT}` })],
    ['no commit field', JSON.stringify({ sha: COMMIT })],
    ['text that is not JSON', COMMIT],
  ] as const) {
    it(`reads no commit where the commit file holds ${what}`, () => {
      writeFileSync(join(root.path, 'dist', 'commit.json'), text);
      assert.equal(read(), undefined);
    });
  }
});
