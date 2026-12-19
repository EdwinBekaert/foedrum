import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type MappedReport, testsAddedBy } from '../../src/checks/red-proof.ts';
import type { DiffFile } from '../../src/formats/unified-diff.ts';

describe('testsAddedBy: a placed test whose name a removed line quotes, in a file that drops no opening line', () => {
  const root = '/work/tree';
  const placedAt = (name: string): MappedReport[] => [
    {
      tests: [
        {
          name,
          result: 'failed',
          leaf: true,
          detail: '',
          location: { file: `${root}/test/a.test.ts`, line: 4 },
        },
      ],
      other: '',
    },
  ];
  // The name sits on a line of its own below `it(`, so the change drops no line that opens a call.
  const madeAsync: DiffFile = {
    oldPath: 'test/a.test.ts',
    newPath: 'test/a.test.ts',
    added: ["  'sums two numbers', async () => {"],
    removed: ["  'sums two numbers', () => {"],
    addedAt: [4],
  };

  it('reads the test as an older one whose declaration the round edited', () => {
    assert.deepEqual(testsAddedBy(placedAt('sums two numbers'), [madeAsync], root, false, []), []);
  });

  it('reads the same test as added when no removed line quotes its name: regression test', () => {
    const unrelated: DiffFile = { ...madeAsync, removed: ["  'merges two numbers', () => {"] };
    assert.deepEqual(testsAddedBy(placedAt('sums two numbers'), [unrelated], root, false, []), [
      'sums two numbers',
    ]);
  });
});
