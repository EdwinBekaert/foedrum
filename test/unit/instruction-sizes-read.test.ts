// The file read of `node scripts/instruction-sizes.ts` (#1530), in place of the removed
// test/integration/instruction-sizes.test.ts: a file git lists but the working tree no longer has
// is gone, not empty; any other read error is a failure. The report is tested in
// instruction-sizes-shell.test.ts.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { readIfPresent } from '../../scripts/instruction-sizes.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

describe('readIfPresent', () => {
  let dir: TempDir;
  beforeEach(() => {
    dir = makeTempDir('instruction-sizes-read');
  });
  afterEach(() => dir.remove());

  it('returns the text of a file that is there', () => {
    writeFileSync(join(dir.path, 'new.md'), 'n\n');
    assert.equal(readIfPresent(join(dir.path, 'new.md')), 'n\n');
  });

  it('returns the empty text of an empty file, which is not a file that is gone', () => {
    writeFileSync(join(dir.path, '.gitkeep'), '');
    assert.equal(readIfPresent(join(dir.path, '.gitkeep')), '');
  });

  it('returns undefined for a file that is not there', () => {
    assert.equal(readIfPresent(join(dir.path, 'old.md')), undefined);
  });

  it('throws for a path it cannot read as a file, which is not a file that is gone', () => {
    mkdirSync(join(dir.path, 'folder'));
    assert.throws(() => readIfPresent(join(dir.path, 'folder')), { code: 'EISDIR' });
  });
});
