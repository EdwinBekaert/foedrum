// The findings of a Taster that name a place the Gauger's tests guard keeps (ADR 0528): they go
// back to the Gauger, by their file and line.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { gaugerFindings, type KeptTests } from '../../src/checks/kept-findings.ts';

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

  it('names none for no findings, or when nothing is kept', () => {
    assert.deepEqual(gaugerFindings([], kept), []);
    const nothing: KeptTests = { files: new Set(), lines: new Map() };
    assert.deepEqual(gaugerFindings([{ file: 'test/old.test.ts', line: 1 }], nothing), []);
  });
});
