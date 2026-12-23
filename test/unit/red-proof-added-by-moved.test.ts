import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { testsAddedBy } from '../../src/checks/red-proof.ts';
import type { DiffFile } from '../../src/formats/unified-diff.ts';
import { fileChange, unplacedReport } from '../helpers/added-tests.ts';

describe('testsAddedBy: which opening lines a round moved to another file', () => {
  const opening = (name: string) => `it('${name}', () => {});`;
  const moved = opening('returns nothing');
  const other = opening('returns a list');
  const dropped = opening('returns one');
  const addedIn = (names: string[], diff: DiffFile[], ...atStart: string[]) =>
    testsAddedBy(unplacedReport(...names), diff, '/work/tree', false, atStart);

  it('reads a test moved into a block, at another indentation, as moved', () => {
    const diff = [
      fileChange('test/a.test.ts', [], [moved]),
      fileChange('test/b.test.ts', [`  ${moved}`], []),
    ];
    assert.deepEqual(addedIn(['returns nothing'], diff, moved), []);
  });

  it('reads a test moved out of a file the round deletes as moved', () => {
    const deleted: DiffFile = { oldPath: 'test/a.test.ts', added: [], removed: [moved] };
    const diff = [deleted, fileChange('test/b.test.ts', [moved], [])];
    assert.deepEqual(addedIn(['returns nothing'], diff, moved), []);
  });

  it('reads a test moved out of a file that also renames one as moved', () => {
    const diff = [
      fileChange('test/a.test.ts', [other], [dropped, moved]),
      fileChange('test/b.test.ts', [moved], []),
    ];
    const atStart = `${dropped}\n${moved}`;
    assert.deepEqual(addedIn(['returns a list', 'returns nothing'], diff, atStart), []);
  });

  it('counts one of two files that gain a moved test from a file that also drops another', () => {
    const diff = [
      fileChange('test/a.test.ts', [], [moved, dropped]),
      fileChange('test/b.test.ts', [moved], []),
      fileChange('test/c.test.ts', [moved], []),
    ];
    const names = ['returns nothing', 'returns nothing'];
    assert.deepEqual(addedIn(names, diff, `${moved}\n${dropped}`), ['returns nothing']);
  });

  it('counts a new test of a renamed name once the one line its file gave away is taken', () => {
    const diff = [
      fileChange('test/a.test.ts', [other], [dropped, moved]),
      fileChange('test/b.test.ts', [moved], []),
      fileChange('test/c.test.ts', [dropped], []),
    ];
    const names = ['returns a list', 'returns nothing', 'returns one'];
    assert.deepEqual(addedIn(names, diff, `${dropped}\n${moved}`), ['returns one']);
  });

  it('adds no test when a round moves two into one file', () => {
    const diff = [
      fileChange('test/a.test.ts', [], [moved, other]),
      fileChange('test/b.test.ts', [moved, other], []),
    ];
    const names = ['returns nothing', 'returns a list'];
    assert.deepEqual(addedIn(names, diff, `${moved}\n${other}`), []);
  });

  it('gives a moved test to an edited file that gained it, before a new one of its name', () => {
    const diff = [
      fileChange('test/a.test.ts', [], [moved]),
      fileChange('test/c.test.ts', [moved], []),
      fileChange('test/b.test.ts', [moved], [dropped]),
    ];
    const names = ['returns nothing', 'returns nothing'];
    assert.deepEqual(addedIn(names, diff, moved, dropped), ['returns nothing']);
  });

  it('counts a new test of the old name of a test of several lines its file renamed', () => {
    const lines = (name: string) => [`it('${name}', () => {`, '  assert.equal(count(), 1);', '});'];
    const diff = [
      fileChange('test/a.test.ts', lines('returns a list'), lines('returns one')),
      fileChange('test/b.test.ts', lines('returns one'), []),
    ];
    const names = ['returns a list', 'returns one'];
    const atStart = lines('returns one').join('\n');
    assert.deepEqual(addedIn(names, diff, atStart), ['returns one']);
  });

  it('leaves the second of two tests of one name to another file than the edited one that took the first', () => {
    const diff = [
      fileChange('test/a.test.ts', [], [moved, moved]),
      fileChange('test/b.test.ts', [moved], [dropped]),
      fileChange('test/c.test.ts', [moved], []),
    ];
    const names = ['returns nothing', 'returns nothing'];
    assert.deepEqual(addedIn(names, diff, `${moved}\n${moved}`, dropped), []);
  });

  it('gives away nothing for a line a file only reorders within itself', () => {
    const diff = [
      fileChange('test/a.test.ts', [moved], [moved, other]),
      fileChange('test/b.test.ts', [other], []),
    ];
    const names = ['returns nothing', 'returns a list'];
    assert.deepEqual(addedIn(names, diff, `${moved}\n${other}`), []);
  });
});
