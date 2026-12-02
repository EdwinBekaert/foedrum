// The question whether a commit is on the line to another is written once (#1225, ADR 0452): the
// branch push, the base readers and the rest all ask it through `isAncestorIn`, which runs the
// ancestry check and reads its exit codes, so no copy of it can drift from the others.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, it } from 'node:test';

const src = join(import.meta.dirname, '..', '..', 'src');

/** The files under src/ (as `/` paths from the repository's root) that run git's ancestry check. */
const askingAncestry = (): string[] =>
  readdirSync(src, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => readFileSync(file, 'utf8').includes('--is-ancestor'))
    .map((file) => `src/${relative(src, file).split(sep).join('/')}`)
    .sort();

describe('the ancestry check (#1225)', () => {
  it('is run in one place of src/, the helper every caller asks through', () => {
    assert.deepEqual(askingAncestry(), ['src/workspace/clone-git.ts']);
  });
});
