// Which finally lines and which files withoutAfterFinally reads (ADR 1696): V8 writes the
// unreachable branch only when the finally line holds nothing but the catch's `}`, `finally` and the
// `{`, and only for JavaScript and TypeScript. The recorded answerHint shape is after-finally.test.ts's.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withoutAfterFinally } from '../../src/checks/after-finally.ts';

/** A function whose try returns on line 3, then `rest` from line 4 on. */
const textWith = (...rest: string[]): string =>
  ['export const f = (): number => {', '  try {', '    return g();', ...rest].join('\n');

/** The branches the report holds on `line` of `file` once `source` has been read for it. */
const branchesOn = (file: string, source: string, line: number) =>
  withoutAfterFinally(
    new Map([[file, new Map([[line, { hits: 1, branches: { taken: 0, total: 1 } }]])]]),
    new Map([[file, source]]),
  )
    .get(file)
    ?.get(line)?.branches;

const taken = { taken: 1, total: 1 };
const untaken = { taken: 0, total: 1 };
const closed = ['    done();', '  }', '};', ''];

describe('withoutAfterFinally: the finally line V8 writes the unreachable branch on', () => {
  it('counts the branch of a finally line that holds only the catch brace, finally and its brace', () => {
    const source = textWith('  } catch {', '    return 2;', '  } finally {', ...closed);
    assert.deepEqual(branchesOn('src/a.ts', source, 6), taken);
  });

  it('keeps the branch when the catch block ends on the finally line, with or without a parameter', () => {
    for (const head of [
      '  } catch { return 2; } finally {',
      '  } catch (e) { return 2; } finally {',
    ]) {
      assert.deepEqual(branchesOn('src/a.ts', textWith(head, ...closed), 4), untaken, head);
    }
  });

  it('keeps the branch when the finally block starts on the finally line', () => {
    const source = textWith(
      '  } catch {',
      '    return 2;',
      '  } finally { done();',
      '  }',
      '};',
      '',
    );
    assert.deepEqual(branchesOn('src/a.ts', source, 6), untaken);
  });

  it('keeps the branch when the finally block is empty on the finally line', () => {
    const source = textWith('  } catch {', '    return 2;', '  } finally {}', '};', '');
    assert.deepEqual(branchesOn('src/a.ts', source, 6), untaken);
  });

  it('keeps the branch when the file ends after the finally brace', () => {
    const source = textWith('  } catch {', '    return 2;', '  } finally {');
    assert.deepEqual(branchesOn('src/a.ts', source, 6), untaken);
  });
});

describe('withoutAfterFinally: the files it reads', () => {
  const source = textWith('  } catch {', '    return 2;', '  } finally {', ...closed);

  it('counts the branch in each JavaScript and TypeScript extension', () => {
    for (const extension of ['js', 'mjs', 'cjs', 'jsx', 'ts', 'mts', 'cts', 'tsx']) {
      assert.deepEqual(branchesOn(`src/a.${extension}`, source, 6), taken, extension);
    }
  });

  it('keeps the branch of the same text in a file of another language or a lookalike name', () => {
    for (const name of ['a.cs', 'a.java', 'a.dart', 'a.ts.cs', 'a.json', 'ats', 'a.tsx.map']) {
      assert.deepEqual(branchesOn(`src/${name}`, source, 6), untaken, name);
    }
  });
});
