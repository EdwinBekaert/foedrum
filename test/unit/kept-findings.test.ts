// The findings of a Taster that name a place the Gauger's tests guard keeps (ADR 0528): they go
// back to the Gauger, by their file and line.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { gaugerFindings, type KeptTests, keptTestsOf } from '../../src/checks/kept-findings.ts';
import type { DiffFile } from '../../src/formats/unified-diff.ts';

// An older test file the base holds, and a new one whose lines 1 to 3 the red step added.
const kept: KeptTests = {
  files: new Set(['test/old.test.ts']),
  lines: new Map([['test/add.test.ts', new Set([1, 2, 3])]]),
};

describe('gaugerFindings (ADR 0528)', () => {
  it('names a finding at a line of an older test file the base holds', () => {
    assert.deepEqual(gaugerFindings([{ file: 'test/old.test.ts', line: 40 }], kept), [0]);
  });

  it('names a finding at a line the red step added to a test file', () => {
    assert.deepEqual(gaugerFindings([{ file: 'test/add.test.ts', line: 2 }], kept), [0]);
  });

  it('leaves a finding at a line of the same file the red step did not add, which is the Cellarman’s', () => {
    assert.deepEqual(gaugerFindings([{ file: 'test/add.test.ts', line: 9 }], kept), []);
  });

  it('leaves a finding in a file the guard keeps nothing of', () => {
    assert.deepEqual(gaugerFindings([{ file: 'src/add.ts', line: 2 }], kept), []);
  });

  it('leaves a finding that names no file, which is about the change as a whole', () => {
    assert.deepEqual(gaugerFindings([{}], kept), []);
  });

  it('names the findings by their number in the list, in order, and only those', () => {
    const found = [
      { file: 'src/add.ts', line: 2 },
      { file: 'test/add.test.ts', line: 3 },
      {},
      { file: 'test/old.test.ts', line: 1 },
      { file: 'test/add.test.ts', line: 10 },
    ];
    assert.deepEqual(gaugerFindings(found, kept), [1, 3]);
  });

  // A finding with a file but no line is about the file as a whole: it is the Gauger's only where
  // the guard keeps every line of the file.
  it('names a finding with no line in a test file the base holds', () => {
    assert.deepEqual(gaugerFindings([{ file: 'test/old.test.ts' }], kept), [0]);
  });

  it('leaves a finding with no line in a file of which only some lines are kept', () => {
    assert.deepEqual(gaugerFindings([{ file: 'test/add.test.ts' }], kept), []);
  });

  it('names none for no findings, or when nothing is kept', () => {
    assert.deepEqual(gaugerFindings([], kept), []);
    const nothing: KeptTests = { files: new Set(), lines: new Map() };
    assert.deepEqual(gaugerFindings([{ file: 'test/old.test.ts', line: 1 }], nothing), []);
  });
});

describe('keptTestsOf (ADR 0528)', () => {
  const isTest = (path: string): boolean => path.startsWith('test/');
  const added = (path: string, at: readonly number[]): DiffFile => ({
    newPath: path,
    added: at.map((line) => `line ${line}`),
    addedAt: at,
    removed: [],
  });
  const held = new Set(['test/old.test.ts', 'test/other.test.ts']);

  it('keeps every test file the base holds whole, whatever the red step changed', () => {
    const kept = keptTestsOf({ held, red: [added('test/add.test.ts', [1])], isTest });
    assert.deepEqual([...kept.files].sort(), ['test/old.test.ts', 'test/other.test.ts']);
  });

  it('keeps the lines the red step added to a test file, out of order and across files', () => {
    const kept = keptTestsOf({
      held,
      red: [added('test/b.test.ts', [9, 2]), added('test/a.test.ts', [5, 1, 3])],
      isTest,
    });
    assert.deepEqual(
      [...kept.lines]
        .map(([path, at]) => [path, [...at].sort((a, b) => a - b)])
        .sort(([a], [b]) => String(a).localeCompare(String(b))),
      [
        ['test/a.test.ts', [1, 3, 5]],
        ['test/b.test.ts', [2, 9]],
      ],
    );
  });

  it('keeps no line of a file that is no test file, or that the red step deleted', () => {
    const deleted: DiffFile = { oldPath: 'test/gone.test.ts', added: [], removed: ['x'] };
    const kept = keptTestsOf({
      held,
      red: [added('src/add.ts', [1, 2]), deleted, added('test/add.test.ts', [4])],
      isTest,
    });
    assert.deepEqual([...kept.lines.keys()], ['test/add.test.ts']);
    assert.deepEqual([...(kept.lines.get('test/add.test.ts') ?? [])], [4]);
  });
});
