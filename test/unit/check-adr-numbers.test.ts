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
  describe('a record named by the issue its change closes (ADR 1455)', () => {
    it('exits 0 for an issue-numbered record beside a four-digit one: regression test', () => {
      assert.deepEqual(runWith(['0526-y.md', '1452-x.md']), { code: 0, out: '' });
    });

    it('exits 1 naming both files of two records with one issue number: regression test', () => {
      assert.deepEqual(runWith(['1452-a.md', '1452-b.md']), {
        code: 1,
        out: 'docs/adr/1452-a.md and 1452-b.md: two records numbered 1452\n',
      });
    });

    it('exits 0 for a lettered record beside the record of its issue number: regression test', () => {
      assert.deepEqual(runWith(['1452-x.md', '1452b-y.md']), { code: 0, out: '' });
    });

    it('exits 1 naming both files of two records with one lettered id', () => {
      assert.deepEqual(runWith(['1452-x.md', '1452b-a.md', '1452b-b.md']), {
        code: 1,
        out: 'docs/adr/1452b-a.md and 1452b-b.md: two records numbered 1452b\n',
      });
    });

    it('exits 1 naming both files of two records with one five-digit issue number', () => {
      assert.deepEqual(runWith(['1000-a.md', '10000-b.md', '10000-c.md']), {
        code: 1,
        out: 'docs/adr/10000-b.md and 10000-c.md: two records numbered 10000\n',
      });
    });
  });
});
