import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { clausesIn } from '../../src/checks/adr-records.ts';

const read = (text: string) =>
  clausesIn(text, 0).map(({ entries, end }) => ({ entries, rest: text.slice(end) }));

describe('clausesIn', () => {
  it('keeps a link inside an annotation in it, whatever its target holds', () => {
    const annotated = '[0011](0011-x.md) (as [0012](0012-a(b.md) asks)';
    assert.deepEqual(read(`Accepted, amended by ${annotated} and [0013](0013-z.md)`), [
      {
        entries: [
          { number: '0011', text: annotated },
          { number: '0013', text: '[0013](0013-z.md)' },
        ],
        rest: '',
      },
    ]);
  });

  it('leaves an annotation that never closes out of its entry', () => {
    assert.deepEqual(read('amended by [0011](0011-x.md) (never closed'), [
      { entries: [{ number: '0011', text: '[0011](0011-x.md)' }], rest: ' (never closed' },
    ]);
  });

  it('takes no entry from a link with a space in its target', () => {
    assert.deepEqual(read('amended by [0011](0011 x.md)'), [
      { entries: [], rest: '[0011](0011 x.md)' },
    ]);
  });
});
