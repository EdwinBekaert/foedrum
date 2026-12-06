// The program a test line runs, read as its first word (ADR 1507).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { programOfLine } from '../../src/checks/test-line.ts';

describe('programOfLine', () => {
  it('reads the first word by its file name, in lower case, without a folder or a Windows extension', () => {
    assert.equal(programOfLine('.venv/bin/pytest {files}'), 'pytest');
    assert.equal(
      programOfLine('"C:\\Program Files\\Python312\\Python.EXE" run.py {files}'),
      'python',
    );
    assert.equal(programOfLine('PYTEST.cmd {files}'), 'pytest');
  });

  it('reads the first word, not a later one', () => {
    assert.equal(programOfLine('npm test -- --dir packages/python-sdk {files}'), 'npm');
  });

  it('reads no program of a line that joins commands', () => {
    assert.equal(programOfLine('cd tests; pytest {files}'), undefined);
    assert.equal(programOfLine('pytest {files} | tee out.txt'), undefined);
  });

  it('reads no program of an empty line', () => {
    assert.equal(programOfLine('  '), undefined);
  });
});
