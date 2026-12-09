// The branch V8 adds after a `try` whose every path returns or throws (ADR 1696), on LCOV that
// node's test runner wrote for the two shapes below, through withoutAfterFinally and then
// judgeCoverage: the unreachable branch on the `finally` line is not an untaken one, every other
// untaken branch still is.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withoutAfterFinally } from '../../src/checks/after-finally.ts';
import type { EffectiveModule } from '../../src/checks/test-map.ts';
import { judgeCoverage } from '../../src/checks/uncovered.ts';
import { parseLcov } from '../../src/formats/lcov.ts';

const modules: EffectiveModule[] = [
  {
    added: false,
    module: {
      name: 'calc',
      code: ['src/**'],
      tests: { paths: ['test/**'] },
      testReport: { format: 'tap', path: 'tap.txt' },
      coverage: { format: 'lcov', path: 'lcov.info' },
    },
  },
];

/** answerHint's shape: the try returns, the catch returns or rethrows, so nothing follows the finally. */
const hint = [
  'export const hint = (open: () => { read: () => string; close: () => void }): string | undefined => {',
  '  const store = open();',
  '  try {',
  '    return store.read();',
  '  } catch (error) {',
  '    if (error instanceof RangeError) return undefined;',
  '    throw error;',
  '  } finally {',
  '    store.close();',
  '  }',
  '};',
  '',
].join('\n');
/** What node wrote for `hint` run by a test that read, hit a RangeError and hit another error. */
const hintHits = 'DA:1,1 DA:2,3 DA:3,3 DA:4,3 DA:5,3 DA:6,2 DA:7,1 DA:8,3 DA:9,3 DA:10,3 DA:11,1';
const hintBranches = 'BRDA:1,0,0,1 BRDA:1,1,0,3 BRDA:5,2,0,2 BRDA:6,3,0,1 BRDA:8,4,0,0';

/** A catch that falls through into the finally and on to the line after it, as node recorded it. */
const swallow = [
  'export const swallow = (',
  '  open: () => { read: () => string; close: () => void },',
  '  note: (error: unknown) => void,',
  '): string | undefined => {',
  '  const store = open();',
  '  try {',
  '    return store.read();',
  '  } catch (error) {',
  '    if (error instanceof RangeError) return undefined;',
  '    note(error);',
  '  } finally {',
  '    store.close();',
  '  }',
  '  return undefined;',
  '};',
  '',
].join('\n');
const swallowHits =
  'DA:1,1 DA:2,2 DA:3,2 DA:4,2 DA:5,2 DA:6,2 DA:7,2 DA:8,2 DA:9,1 DA:10,0 DA:11,2 DA:12,2 DA:13,2 DA:14,0 DA:15,1';
const swallowBranches =
  'BRDA:1,0,0,1 BRDA:1,1,0,2 BRDA:8,2,0,1 BRDA:9,3,0,0 BRDA:11,4,0,0 BRDA:13,5,0,0';

/** A try that returns with a finally and no catch at all, as the same untaken branch sits on its finally line. */
const bare = [
  'export const bare = (open: () => { read: () => string; close: () => void }): string => {',
  '  const store = open();',
  '  try {',
  '    return store.read();',
  '  } finally {',
  '    store.close();',
  '  }',
  '};',
  '',
].join('\n');
const bareHits = 'DA:1,1 DA:2,1 DA:3,1 DA:4,1 DA:5,1 DA:6,1 DA:8,1';
const bareBranches = 'BRDA:1,0,0,1 BRDA:5,1,0,0';

const range = (from: number, to: number): number[] =>
  Array.from({ length: to - from + 1 }, (_, index) => from + index);

/** The lines judgeCoverage fails among `lines` of `src/calc.ts`, whose text is `source`, for the records. */
const failing = (
  source: string | undefined,
  hits: string,
  branches: string,
  lines: number[],
): { line: number; branch: boolean }[] => {
  const text = [
    'SF:src/calc.ts',
    ...hits.split(' '),
    ...branches.split(' '),
    'end_of_record',
    '',
  ].join('\n');
  const read = parseLcov(text, '/work/repo');
  if (!read.readable) return assert.fail(read.reason);
  const sources = new Map(source === undefined ? [] : [['src/calc.ts', source]]);
  return judgeCoverage({
    modules,
    changed: [{ path: 'src/calc.ts', addedAt: lines }],
    report: withoutAfterFinally(read.report, sources),
    foldCase: false,
  }).uncovered.map(({ line, branch }) => ({ line, branch }));
};

describe('withoutAfterFinally: the finally of a try that never completes', () => {
  it('passes the recorded answerHint shape, whose finally line holds only the unreachable branch', () => {
    assert.deepEqual(failing(hint, hintHits, hintBranches, range(1, 11)), []);
  });

  it('keeps the unreachable branch on the finally line when no source is given for the file', () => {
    assert.deepEqual(failing(undefined, hintHits, hintBranches, [8]), [{ line: 8, branch: true }]);
  });

  it('fails a finally line whose catch falls through, the branch it did not take being a real one', () => {
    assert.deepEqual(failing(swallow, swallowHits, swallowBranches, [11]), [
      { line: 11, branch: true },
    ]);
  });

  it('fails a finally line whose try block falls through when the catch returns or throws', () => {
    const falls = hint.replace('    return store.read();', '    store.read();');
    assert.deepEqual(failing(falls, hintHits, hintBranches, [8]), [{ line: 8, branch: true }]);
  });

  it('fails a finally line with a second untaken branch, which the unreachable one does not explain', () => {
    assert.deepEqual(failing(hint, hintHits, `${hintBranches} BRDA:8,9,0,0`, [8]), [
      { line: 8, branch: true },
    ]);
  });

  it('fails the lines of the same file that are not the finally, as the recorded report has them', () => {
    // Line 9 is an ordinary line with an untaken branch, and line 14 the one after the finally.
    assert.deepEqual(failing(swallow, swallowHits, swallowBranches, [9, 10, 13, 14]), [
      { line: 9, branch: true },
      { line: 10, branch: false },
      { line: 13, branch: true },
      { line: 14, branch: false },
    ]);
  });

  it('fails the finally line of a try that returns and has no catch, since only a try with a catch is explained', () => {
    assert.deepEqual(failing(bare, bareHits, bareBranches, [5]), [{ line: 5, branch: true }]);
  });

  it('fails the finally line of a try with no catch whose finally block returns too', () => {
    const returning = bare.replace('    store.close();', '    return store.close();');
    assert.deepEqual(failing(returning, bareHits, bareBranches, [5]), [{ line: 5, branch: true }]);
  });

  it('does not take a finally written in a comment for the keyword', () => {
    const commented = hint.replace(
      '    if (error instanceof RangeError) return undefined;',
      '    if (error instanceof RangeError) return undefined; // } finally {',
    );
    assert.deepEqual(failing(commented, hintHits, `${hintBranches} BRDA:6,9,0,0`, [6, 8]), [
      { line: 6, branch: true },
    ]);
  });
});
