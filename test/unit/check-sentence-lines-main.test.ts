// The last lines of scripts/check-sentence-lines.ts: which pages it reads under a root and when it
// runs.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { exitCodeWhenMain } from '../../scripts/check-sentence-lines.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

describe('node scripts/check-sentence-lines.ts, its main', () => {
  let dir: TempDir;
  beforeEach(() => {
    dir = makeTempDir('check-sentence-lines-main');
    mkdirSync(join(dir.path, 'docs', 'design', 'sub'), { recursive: true });
  });
  afterEach(() => dir.remove());

  const page = (name: string, text: string) =>
    writeFileSync(join(dir.path, 'docs', 'design', name), text);

  it('does nothing when the file is imported', () => {
    page('a.md', 'One. Two.\n');
    const out: string[] = [];
    assert.equal(
      exitCodeWhenMain(false, dir.path, (text) => out.push(text)),
      undefined,
    );
    assert.deepEqual(out, []);
  });

  it('reads the pages in docs/design/ under the root, folders below it too, and names them by their path', () => {
    page('a.md', 'One.\nTwo.\n');
    page(join('sub', 'b.md'), 'Three. Four.\n');
    const out: string[] = [];
    assert.equal(
      exitCodeWhenMain(true, dir.path, (text) => out.push(text)),
      1,
    );
    assert.match(out.join(''), /^docs\/design\/sub\/b\.md:1: /);
  });

  it('exits 0 for pages of one sentence per line', () => {
    page('a.md', 'One.\nTwo.\n');
    const out: string[] = [];
    assert.equal(
      exitCodeWhenMain(true, dir.path, (text) => out.push(text)),
      0,
    );
    assert.deepEqual(out, []);
  });
});
