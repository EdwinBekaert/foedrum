import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type MappedReport, testsAddedBy } from '../../src/checks/red-proof.ts';
import type { DiffFile } from '../../src/formats/unified-diff.ts';

describe('testsAddedBy: a name an edited file keeps is declared once, not twice', () => {
  const root = '/work/tree';
  const unplaced = (...names: string[]): MappedReport[] => [
    {
      tests: names.map((name) => ({ name, result: 'passed' as const, leaf: true, detail: '' })),
      other: '',
    },
  ];
  const change = (path: string, added: string[], removed: string[]): DiffFile => ({
    oldPath: path,
    newPath: path,
    added,
    removed,
    addedAt: added.map((_, index) => index + 3),
  });
  const atStart = ["it('returns nothing', () => {});"];
  const madeAsync = change(
    'test/a.test.ts',
    ["it('returns nothing', async () => {"],
    ["it('returns nothing', () => {"],
  );

  it('reads a net new test of a name another file keeps in an edited opening line as added', () => {
    const diff = [madeAsync, change('test/b.test.ts', ["it('returns nothing', () => {"], [])];
    const reports = unplaced('returns nothing', 'returns nothing');
    assert.deepEqual(testsAddedBy(reports, diff, root, false, atStart), ['returns nothing']);
  });

  it('does not let the declarations an edit drops cancel the ones the start files hold', () => {
    const startFile = ["it('old name', () => {});\nconst label = 'returns nothing';"];
    const droppingEdit = change(
      'test/a.test.ts',
      ["it('new name', () => {"],
      ["it('old name', () => {", "const label = 'returns nothing';"],
    );
    assert.deepEqual(
      testsAddedBy(unplaced('returns nothing'), [droppingEdit], root, false, startFile),
      [],
    );
  });

  it('reads the one test of a name an edited file keeps as no added test: regression test', () => {
    assert.deepEqual(
      testsAddedBy(unplaced('returns nothing'), [madeAsync], root, false, atStart),
      [],
    );
  });
});
