// Several records of one file in an LCOV report, where one leaves out a branch: node does so for a
// branch that ran as often as the code around it.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { parseLcov } from '../../src/formats/lcov.ts';

const recorded = (run: string): string =>
  readFileSync(
    join(import.meta.dirname, '..', 'fixtures', 'merge-coverage', `${run}.lcov.info`),
    'utf8',
  );

/** The branches of each line of `file` that has any, as `[line, taken, total]`. */
const branchesOf = (text: string, file: string): number[][] => {
  const parsed = parseLcov(text, '/repo');
  assert.ok(parsed.readable, parsed.readable ? '' : parsed.reason);
  return [...(parsed.report.get(file) ?? [])]
    .flatMap(([line, { branches }]) =>
      branches === undefined ? [] : [[line, branches.taken, branches.total]],
    )
    .sort(([one = 0], [other = 0]) => one - other);
};

describe('parseLcov, several records of one file', () => {
  it('counts a branch a record leaves out as taken when that record ran its line', () => {
    const joined = branchesOf(
      recorded('positive') + recorded('other'),
      '.foedrum/tmp/capture/sign.ts',
    );
    assert.deepEqual(joined, [
      [1, 2, 2],
      [3, 1, 1],
      [4, 1, 1],
      [7, 1, 1],
      // Neither run took it, and the one that leaves it out did not run the line.
      [10, 0, 1],
    ]);
  });

  it('takes no branch of a line no record ran', () => {
    const record = 'SF:a.ts\nBRDA:3,0,0,-\nBRDA:3,0,1,-\nDA:3,0\nend_of_record\n';
    assert.deepEqual(branchesOf(record + record, 'a.ts'), [[3, 0, 2]]);
  });

  it('takes no left-out branch from a record that never called a function of the line', () => {
    const uncalled = 'SF:a.ts\nFN:2,pick\nFNDA:0,pick\nBRDA:1,0,0,1\nDA:1,1\nDA:2,1\n';
    const called = 'SF:a.ts\nFN:2,pick\nFNDA:1,pick\nBRDA:2,0,0,0\nDA:2,1\n';
    // The first record ends at the next SF, with no end_of_record.
    assert.deepEqual(branchesOf(`${uncalled}${called}end_of_record\n`, 'a.ts'), [
      [1, 1, 1],
      [2, 0, 1],
    ]);
  });

  it('matches the nth FNDA of a record with the nth of its FN lines', () => {
    const listing = 'SF:a.ts\nBRDA:5,0,0,1\nBRDA:5,0,1,0\nDA:5,1\nend_of_record\n';
    const functions = 'FN:1,pick\nFN:5,drop\nFNDA:1,pick\nFNDA:0,drop\n';
    // It ran both declarations and lists no branch of the second, a function it never called.
    const uncalled = `SF:a.ts\n${functions}BRDA:1,0,0,1\nDA:1,1\nDA:5,1\nend_of_record\n`;
    assert.deepEqual(branchesOf(listing + uncalled, 'a.ts'), [
      [1, 1, 1],
      [5, 1, 2],
    ]);
  });
});
