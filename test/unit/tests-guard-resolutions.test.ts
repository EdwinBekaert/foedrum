// What the testsUnchanged guard's core excuses for a resolution in a file a merge of the base left
// unmerged: no more than the proven step's lines the resolution took, and never a line main wrote
// again.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { changedTestLines, takenByBase } from '../../src/checks/tests-unchanged.ts';

const API = 'test/api.test.mjs';
const LINE = 'assert.ok(res.body.ok);';

const side = (...lines: string[]) => new Map([[API, lines.map((line) => `${line}\n`).join('')]]);
const unmerged = new Set([API]);

/** The lines found missing when the step added `LINE` once and the tip holds none of it. */
const missing = (first: Map<string, string>, merged: Map<string, string>) =>
  changedTestLines(
    [{ oldPath: API, newPath: API, added: [LINE], removed: [] }],
    {
      files: side(),
      before: side(),
      merges: [{ branched: side(), main: side(), first, merged, unmerged }],
    },
    [
      {
        module: {
          name: 'api',
          code: ['src/**'],
          tests: { paths: ['test/**'] },
          testReport: { format: 'tap', path: 'report.tap' },
          coverage: 'none',
        },
        added: false,
      },
    ],
    { foldCase: false },
  );

describe('changedTestLines after a resolution in an unmerged test file', () => {
  it("excuses the step's copy that the resolution took, though the line held another one", () => {
    assert.deepEqual(missing(side(LINE, LINE), side()), []);
  });

  it('excuses nothing when the resolution took only a copy added since the step', () => {
    assert.deepEqual(missing(side(LINE, LINE), side(LINE)), [{ path: API, line: LINE }]);
  });
});

describe('takenByBase with a file a merge left unmerged', () => {
  it('still cancels an earlier takeout by a line main wrote again in that file', () => {
    const taken = takenByBase([
      { branched: side(LINE), main: side(), first: side(LINE), merged: side() },
      { branched: side(), main: side(LINE), first: side(), merged: side(LINE), unmerged },
    ]);
    assert.equal(taken.size, 0);
  });
});
