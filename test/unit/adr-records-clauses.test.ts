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

  it('closes an annotation at the parenthesis right after a link inside it', () => {
    const annotated = '[0011](0011-x.md) (see [0012](0012-y.md))';
    assert.deepEqual(read(`amended by ${annotated}`), [
      { entries: [{ number: '0011', text: annotated }], rest: '' },
    ]);
  });

  it('reads the last entry of a list written with a comma before and', () => {
    assert.deepEqual(
      read('amended by [0011](0011-x.md), [0012](0012-y.md), and [0013](0013-z.md)'),
      [
        {
          entries: [
            { number: '0011', text: '[0011](0011-x.md)' },
            { number: '0012', text: '[0012](0012-y.md)' },
            { number: '0013', text: '[0013](0013-z.md)' },
          ],
          rest: '',
        },
      ],
    );
  });

  it('leaves an annotation that never closes out of its entry', () => {
    assert.deepEqual(read('amended by [0011](0011-x.md) (never closed'), [
      { entries: [{ number: '0011', text: '[0011](0011-x.md)' }], rest: ' (never closed' },
    ]);
  });

  it('reads no back phrase from the tail of a longer word', () => {
    assert.deepEqual(read('unamended by [0011](0011-x.md), extended by [0012](0012-y.md)'), [
      { entries: [{ number: '0012', text: '[0012](0012-y.md)' }], rest: '' },
    ]);
  });

  it('takes no entry from a link with a space in its target', () => {
    assert.deepEqual(read('amended by [0011](0011 x.md)'), [
      { entries: [], rest: '[0011](0011 x.md)' },
    ]);
  });
});
