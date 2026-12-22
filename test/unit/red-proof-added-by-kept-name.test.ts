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

  it('owes a kill for a new test that takes the name of one the same round renamed away', () => {
    const renamed = change(
      'test/a.test.ts',
      ["it('returns a list', () => {"],
      ["it('returns nothing', () => {"],
    );
    const added = change('test/b.test.ts', ["it('returns nothing', () => {"], []);
    const reports = unplaced('returns a list', 'returns nothing');
    assert.deepEqual(testsAddedBy(reports, [renamed, added], root, false, atStart), [
      'returns nothing',
    ]);
  });

  const moved = "it('returns nothing', () => {});";
  const movedAway = change('test/a.test.ts', [], [moved]);
  const movedIn = change('test/b.test.ts', [moved], []);

  it('adds no test when a round moves one to another file', () => {
    const reports = unplaced('returns nothing');
    assert.deepEqual(testsAddedBy(reports, [movedAway, movedIn], root, false, atStart), []);
  });

  /** A report that places a test of the moved name at the added line of each of `files`. */
  const placedIn = (...files: string[]): MappedReport[] => [
    {
      tests: files.map((file) => ({
        name: 'returns nothing',
        result: 'failed' as const,
        leaf: true,
        detail: '',
        location: { file: `${root}/${file}`, line: 3 },
      })),
      other: '',
    },
  ];

  it('adds no test when the report places the moved one in its new file', () => {
    const placed = placedIn('test/b.test.ts');
    assert.deepEqual(testsAddedBy(placed, [movedAway, movedIn], root, false, atStart), []);
  });

  it('counts a new test the report places, of the name of one the same round moved: regression test', () => {
    const added = change('test/c.test.ts', [moved], []);
    const placed = placedIn('test/b.test.ts', 'test/c.test.ts');
    assert.deepEqual(testsAddedBy(placed, [movedAway, movedIn, added], root, false, atStart), [
      'returns nothing',
    ]);
  });

  it('counts a new test of the name of one the same round moved: regression test', () => {
    const added = change('test/c.test.ts', [moved], []);
    const reports = unplaced('returns nothing', 'returns nothing');
    assert.deepEqual(testsAddedBy(reports, [movedAway, movedIn, added], root, false, atStart), [
      'returns nothing',
    ]);
  });

  it('takes the declarations an edit drops off the ones the start files hold', () => {
    const startFile = ["it('old name', () => {});\nconst label = 'returns nothing';"];
    const droppingEdit = change(
      'test/a.test.ts',
      ["it('new name', () => {"],
      ["it('old name', () => {", "const label = 'returns nothing';"],
    );
    assert.deepEqual(
      testsAddedBy(unplaced('returns nothing'), [droppingEdit], root, false, startFile),
      ['returns nothing'],
    );
  });

  it('reads the one test of a name an edited file keeps as no added test: regression test', () => {
    assert.deepEqual(
      testsAddedBy(unplaced('returns nothing'), [madeAsync], root, false, atStart),
      [],
    );
  });
});
