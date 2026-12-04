// scripts/check-adr-numbers.ts without a process: the folder's names are injected (ADR 0021).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { run } from '../../scripts/check-adr-numbers.ts';

const runWith = (names: string[]) => {
  const out: string[] = [];
  const code = run({ list: () => names, out: (text) => out.push(text) });
  return { code, out: out.join('') };
};

describe('node scripts/check-adr-numbers.ts', () => {
  it('exits 1 naming both files of two records with one number', () => {
    assert.deepEqual(runWith(['0541-first.md', '0541-second.md']), {
      code: 1,
      out: 'docs/adr/0541-first.md and 0541-second.md: two records numbered 0541\n',
    });
  });

  it('names a clash in each line, one per record that repeats a number', () => {
    assert.deepEqual(runWith(['0541-a.md', '0541-b.md', '0541-c.md']), {
      code: 1,
      out: 'docs/adr/0541-a.md and 0541-b.md: two records numbered 0541\ndocs/adr/0541-a.md and 0541-c.md: two records numbered 0541\n',
    });
  });

  it('exits 0 and prints nothing for two records whose numbers are one apart', () => {
    assert.deepEqual(runWith(['0541-first.md', '0542-second.md']), { code: 0, out: '' });
  });

  it('exits 0 and prints nothing when README.md sits beside the records', () => {
    assert.deepEqual(runWith(['README.md', '0541-first.md', '0542-second.md']), {
      code: 0,
      out: '',
    });
  });
});
