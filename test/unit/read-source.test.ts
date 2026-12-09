// The text of a changed file in a worktree, which the uncovered-line check reads to tell V8's
// unreachable branch from a real one.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { readSource } from '../../src/formats/coverage-files.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

describe('readSource', () => {
  let dir: TempDir;
  before(() => {
    dir = makeTempDir('read-source');
  });
  after(() => dir.remove());

  it('reads the file at a path with / between folders', () => {
    mkdirSync(join(dir.path, 'src'), { recursive: true });
    writeFileSync(join(dir.path, 'src', 'calc.ts'), 'export const one = 1;\n');
    assert.equal(readSource('src/calc.ts', dir.path), 'export const one = 1;\n');
  });

  it('reads nothing for a file that is not there', () => {
    assert.equal(readSource('src/missing.ts', dir.path), undefined);
  });
});
