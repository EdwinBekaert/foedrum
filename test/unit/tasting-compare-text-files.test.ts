// The lens files a text run of --escaped puts in each scratch Brewery (ADR 1770).

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { lensFilesIn } from '../../scripts/tasting-compare/escaped.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

describe('lensFilesIn', () => {
  let dir: TempDir | undefined;
  afterEach(() => dir?.remove());
  const folderWith = (files: Record<string, string>): string => {
    dir = makeTempDir('lens-files');
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(dir.path, path, '..'), { recursive: true });
      writeFileSync(join(dir.path, path), text);
    }
    return dir.path;
  };

  it('gives the Markdown files of diff/ and plan/ as the Brewery holds lenses, by path', () => {
    const folder = folderWith({
      'plan/sizing.md': 'sizing text',
      'diff/correctness.md': 'correctness text',
      'diff/notes.txt': 'not a lens',
      'other/security.md': 'in no lens folder',
    });
    assert.deepEqual(lensFilesIn(folder), {
      'lenses/diff/correctness.md': 'correctness text',
      'lenses/plan/sizing.md': 'sizing text',
    });
  });

  it('gives the lenses of the folder that is there when the other is not', () => {
    const folder = folderWith({ 'diff/correctness.md': 'correctness text' });
    assert.deepEqual(lensFilesIn(folder), { 'lenses/diff/correctness.md': 'correctness text' });
  });

  it('gives none for a folder that is not there, and throws for a path that is no folder', () => {
    const folder = folderWith({ 'diff/correctness.md': 'x' });
    assert.deepEqual(lensFilesIn(join(folder, 'nowhere')), {});
    // A file where the folder should be fails with ENOTDIR, which is no missing folder.
    writeFileSync(join(folder, 'plan'), 'a file where a folder is');
    assert.throws(() => lensFilesIn(folder), /ENOTDIR|not a directory/i);
  });
});
