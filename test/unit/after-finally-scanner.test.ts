// The text scanner of withoutAfterFinally on a file that ends inside a template literal.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withoutAfterFinally } from '../../src/checks/after-finally.ts';

describe('withoutAfterFinally: a file whose last template is never closed', () => {
  it('still finds the finally before it and explains its one untaken branch', () => {
    const source = [
      'try {',
      '  return 1;',
      '} catch {',
      '  throw new Error();',
      '} finally {',
      '  done();',
      '}',
      'const open = `never closed',
    ].join('\n');
    const report = new Map([
      ['src/calc.ts', new Map([[5, { hits: 2, branches: { taken: 1, total: 2 } }]])],
    ]);
    const judged = withoutAfterFinally(report, new Map([['src/calc.ts', source]]));
    assert.deepEqual(judged.get('src/calc.ts')?.get(5)?.branches, { taken: 2, total: 2 });
  });
});
