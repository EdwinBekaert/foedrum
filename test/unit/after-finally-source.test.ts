// How withoutAfterFinally reads a file's text (ADR 1696): the `finally` of a `try` that never
// completes is found past comments, strings, templates and regular expressions, and nowhere else.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withoutAfterFinally } from '../../src/checks/after-finally.ts';
import type { CoveredLine } from '../../src/formats/coverage-report.ts';

/** A try whose try and catch blocks end in return and throw: its `finally` is the fifth line. */
const closed = [
  'try {',
  '  return 1;',
  '} catch (error) {',
  '  throw error;',
  '} finally {',
  '  done();',
  '}',
];
const FINALLY = 5;

/** The lines of `source` whose one untaken branch is counted as taken, each line holding one. */
const explainedIn = (source: string): number[] => {
  const untaken: CoveredLine = { hits: 1, branches: { taken: 0, total: 1 } };
  const lines = new Map(source.split('\n').map((_, index) => [index + 1, untaken]));
  const report = withoutAfterFinally(new Map([['a.ts', lines]]), new Map([['a.ts', source]]));
  return [...(report.get('a.ts') ?? [])]
    .filter(([, { branches }]) => branches?.taken === branches?.total)
    .map(([number]) => number);
};

/** The lines explained in the text `before` followed by the `body` lines. */
const after = (before: string, body = closed): number[] =>
  explainedIn([before, ...body].join('\n'));
const lineOfFinally = (before: string): number => before.split('\n').length + FINALLY;

describe('withoutAfterFinally: the file text around a finally', () => {
  const skipped: [string, string][] = [
    ['a line comment holding a finally', '// } finally {'],
    ['a block comment over lines holding a try', '/* a\n } finally {\n try { */'],
    ['a string with a brace and an escaped quote', String.raw`const a = "{ \" }", b = '\'';`],
    ['a regular expression with a slash in a class', String.raw`const r = /[/}\/]/g;`],
    ['a regular expression that starts the file', '/}/.test(a);'],
    ['a division', 'const a = (b) / 2 / c;'],
    ['a regular expression after return', 'function f() { return /}/; }'],
    ['a regular expression after typeof', 'const t = typeof /}/;'],
    [
      'a template whose expression holds braces and a template',
      `const t = \`a \${ { b: \`}\` }.b } {\`;`,
    ],
    ['a template with an escaped backtick', 'const t = `a \\` {`;'],
    ['a string left open at its line end', "const s = 'abc"],
    ['a regular expression left open at its line end', 'const r = /abc'],
  ];
  for (const [name, before] of skipped) {
    it(`finds the finally after ${name}`, () => {
      assert.deepEqual(after(before), [lineOfFinally(before)]);
    });
  }

  it('finds a catch without a parameter', () => {
    const body = closed.map((text) => text.replace('catch (error)', 'catch'));
    assert.deepEqual(after('', body), [lineOfFinally('')]);
  });

  it('finds a finally that follows a return after a nested block', () => {
    const body = closed.map((text) =>
      text === '  throw error;' ? '  if (a) { b(); }\n  throw error;' : text,
    );
    assert.deepEqual(after('', body), [lineOfFinally('') + 1]);
  });

  const ends: [string, string][] = [
    ['an unterminated block comment', '/* try {'],
    ['a line comment at the end', '// try {'],
    ['a template left open', '`abc ${'],
    ['a regular expression left open at the end', 'x = /abc'],
    ['a string ending in a backslash', "'abc\\"],
    ['a try at the end', 'try'],
    ['a try that is a property', 'a.try(1);'],
  ];
  for (const [name, source] of ends) {
    it(`finds no finally in ${name}`, () => {
      assert.deepEqual(explainedIn(source), []);
    });
  }

  it('does not take a try with no catch for one that never completes', () => {
    assert.deepEqual(
      explainedIn(['try {', '  return 1;', '} finally {', '  done();', '}'].join('\n')),
      [],
    );
  });

  it('does not take a try with a catch and no finally for one that never completes', () => {
    assert.deepEqual(explainedIn(closed.slice(0, 4).concat('}').join('\n')), []);
  });

  it('does not take a return in a nested block for the end of the block', () => {
    const body = closed.map((text) =>
      text === '  throw error;' ? '  if (a) { return 1; }' : text,
    );
    assert.deepEqual(after('', body), []);
  });

  it('does not take a return that follows an else for a statement of its own', () => {
    const body = closed.map((text) =>
      text === '  throw error;' ? '  if (a) b(); else return 1;' : text,
    );
    assert.deepEqual(after('', body), []);
  });
});

describe('withoutAfterFinally: the lines it leaves as they are', () => {
  const source = closed.join('\n');
  const only = (line: CoveredLine) =>
    withoutAfterFinally(
      new Map([['a.ts', new Map([[FINALLY, line]])]]),
      new Map([['a.ts', source]]),
    )
      .get('a.ts')
      ?.get(FINALLY);

  it('keeps a finally line that has no branches', () => {
    assert.deepEqual(only({ hits: 0 }), { hits: 0 });
  });

  it('keeps a finally line whose branches were all taken', () => {
    assert.deepEqual(only({ hits: 2, branches: { taken: 2, total: 2 } }), {
      hits: 2,
      branches: { taken: 2, total: 2 },
    });
  });

  it('keeps the hits of a finally line it counts the branch of', () => {
    assert.deepEqual(only({ hits: 3, branches: { taken: 1, total: 2 } }), {
      hits: 3,
      branches: { taken: 2, total: 2 },
    });
  });
});
