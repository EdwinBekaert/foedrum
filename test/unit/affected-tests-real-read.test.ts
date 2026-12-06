// The affected tests' real file read (ADR 0241): it hands the file's text over and lets every
// read error through, for the shell to tell a missing file from an unreadable one.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { inCheckout } from '../../scripts/affected-tests.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

describe('inCheckout read', () => {
  let dir: TempDir;
  before(() => {
    dir = makeTempDir('real-read');
    writeFileSync(join(dir.path, 'there.ts'), 'export const there = 1;\n');
    mkdirSync(join(dir.path, 'folder.ts'));
  });
  after(() => dir.remove());

  it('reads the text of a file that is there', async () => {
    const { read } = await inCheckout(dir.path);
    assert.equal(await read(join(dir.path, 'there.ts')), 'export const there = 1;\n');
  });

  it('rejects with ENOENT for a file that is not there', async () => {
    const { read } = await inCheckout(dir.path);
    await assert.rejects(read(join(dir.path, 'gone.ts')), { code: 'ENOENT' });
  });

  it('rejects, not with ENOENT, for a path that cannot be read as a file', async () => {
    const { read } = await inCheckout(dir.path);
    await assert.rejects(read(join(dir.path, 'folder.ts')), (error: NodeJS.ErrnoException) => {
      return error.code !== 'ENOENT';
    });
  });
});
