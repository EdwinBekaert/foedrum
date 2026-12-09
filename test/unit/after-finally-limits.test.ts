// The limits of withoutAfterFinally (ADR 1696): its work grows with the file's size, and a path is
// looked up in the case the file system holds it.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withoutAfterFinally } from '../../src/checks/after-finally.ts';
import type { CoveredLine } from '../../src/formats/coverage-report.ts';

const closed = [
  'try {',
  '  return 1;',
  '} catch (error) {',
  '  throw error;',
  '} finally {',
  '  done();',
  '}',
].join('\n');
const FINALLY = 5;
const untaken: CoveredLine = { hits: 1, branches: { taken: 0, total: 1 } };

/** Whether `source`, with its `finally` at `line`, has that line's untaken branch counted as taken. */
const explains = (source: string, line = FINALLY): boolean => {
  const report = withoutAfterFinally(
    new Map([['a.ts', new Map([[line, untaken]])]]),
    new Map([['a.ts', source]]),
  );
  return report.get('a.ts')?.get(line)?.branches?.taken === 1;
};

describe('withoutAfterFinally: work in step with the size of the file', () => {
  it('finds a finally after many words `try` that open no block', { timeout: 10_000 }, () => {
    assert.equal(explains(`${'try;'.repeat(200_000)}\n${closed}`, FINALLY + 1), true);
  });

  it('finds a finally inside many blocks of a try that are never closed', {
    timeout: 10_000,
  }, () => {
    assert.equal(explains(`${'try {'.repeat(100_000)}\n${closed}`, FINALLY + 1), true);
  });

  it('finds a finally in a file whose blocks nest deeply and all close', {
    timeout: 10_000,
  }, () => {
    const depth = 30_000;
    const nest = `${'try { '.repeat(depth)}${'} catch {} '.repeat(depth)}`;
    assert.equal(explains(`${nest}\n${closed}`, FINALLY + 1), true);
  });
});

describe('withoutAfterFinally: the brackets and statements of a file', () => {
  it('finds a finally after a stray closing bracket and a return outside every block', () => {
    assert.equal(explains(`} return 1;\n${closed}`, FINALLY + 1), true);
  });

  it('finds no finally in a catch whose parameter is never closed', () => {
    assert.equal(explains('try { return 1; } catch (error'), false);
  });

  it('finds no finally in a catch that has no block', () => {
    assert.equal(explains('try { return 1; } catch;\nfinally'), false);
  });
});

describe('withoutAfterFinally: the case of a path', () => {
  const lookup = (foldCase?: boolean): CoveredLine | undefined =>
    withoutAfterFinally(
      new Map([['src/Calc.ts', new Map([[FINALLY, untaken]])]]),
      new Map([['src/calc.ts', closed]]),
      foldCase,
    )
      .get('src/Calc.ts')
      ?.get(FINALLY);

  it('finds the text of a file whose path differs in case where the file system folds it', () => {
    assert.deepEqual(lookup(true)?.branches, { taken: 1, total: 1 });
  });

  it('leaves a file whose path differs in case where the file system keeps it', () => {
    assert.deepEqual(lookup(false)?.branches, { taken: 0, total: 1 });
    assert.deepEqual(lookup()?.branches, { taken: 0, total: 1 });
  });
});
