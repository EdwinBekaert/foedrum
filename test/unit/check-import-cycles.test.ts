// The import-cycle guard's pure core: which relative modules a source file loads when it loads, and
// the rings in a graph of modules. The run on files is tested in check-import-cycles-run.test.ts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadedBy, ringsOf } from '../../scripts/check-import-cycles.ts';

const graph = (edges: Record<string, string[]>) => new Map(Object.entries(edges));

describe('ringsOf', () => {
  it('finds none in a chain', () => {
    assert.deepEqual(ringsOf(graph({ 'a.ts': ['b.ts'], 'b.ts': ['c.ts'], 'c.ts': [] })), []);
  });

  it('finds one for two modules that load each other', () => {
    assert.deepEqual(ringsOf(graph({ 'b.ts': ['a.ts'], 'a.ts': ['b.ts'] })), [['a.ts', 'b.ts']]);
  });

  it('finds one of three, sorted, and leaves out a tail that is not in it', () => {
    assert.deepEqual(
      ringsOf(
        graph({
          'tail.ts': ['c.ts'],
          'c.ts': ['a.ts'],
          'a.ts': ['b.ts'],
          'b.ts': ['c.ts', 'leaf.ts'],
          'leaf.ts': [],
        }),
      ),
      [['a.ts', 'b.ts', 'c.ts']],
    );
  });

  it('finds two separate rings, sorted', () => {
    assert.deepEqual(
      ringsOf(
        graph({
          'y.ts': ['x.ts'],
          'x.ts': ['y.ts', 'a.ts'],
          'a.ts': ['b.ts'],
          'b.ts': ['a.ts'],
        }),
      ),
      [
        ['a.ts', 'b.ts'],
        ['x.ts', 'y.ts'],
      ],
    );
  });

  it('finds a later ring whose module also loads a module of a ring found before it', () => {
    assert.deepEqual(
      ringsOf(
        graph({ 'a.ts': ['b.ts'], 'b.ts': ['a.ts'], 'c.ts': ['a.ts', 'd.ts'], 'd.ts': ['c.ts'] }),
      ),
      [
        ['a.ts', 'b.ts'],
        ['c.ts', 'd.ts'],
      ],
    );
  });

  it('sorts the rings by their first module, whichever closes first', () => {
    assert.deepEqual(
      ringsOf(graph({ 'x.ts': ['y.ts'], 'y.ts': ['x.ts'], 'a.ts': ['b.ts'], 'b.ts': ['a.ts'] })),
      [
        ['a.ts', 'b.ts'],
        ['x.ts', 'y.ts'],
      ],
    );
  });

  it('finds a module that loads itself', () => {
    assert.deepEqual(ringsOf(graph({ 'a.ts': ['a.ts', 'b.ts'], 'b.ts': [] })), [['a.ts']]);
  });
});

describe('loadedBy', () => {
  it('reads a multi-line import, on the line of its keyword', () => {
    assert.deepEqual(loadedBy("const x = 1;\nimport {\n  a,\n  b,\n} from './ab.ts';\n"), [
      { specifier: './ab.ts', line: 2 },
    ]);
  });

  it('reads export { x } from and export * from', () => {
    assert.deepEqual(loadedBy("export { x } from './x.ts';\nexport * from '../all.ts';\n"), [
      { specifier: './x.ts', line: 1 },
      { specifier: '../all.ts', line: 2 },
    ]);
  });

  it("reads import '…', which runs a module for its effect", () => {
    assert.deepEqual(loadedBy("\nimport './effect.ts';\n"), [
      { specifier: './effect.ts', line: 2 },
    ]);
  });

  it("gives an import '…' and an import … from in source order", () => {
    assert.deepEqual(loadedBy("import './effect.ts';\nimport { a } from './a.ts';\n"), [
      { specifier: './effect.ts', line: 1 },
      { specifier: './a.ts', line: 2 },
    ]);
  });

  it('counts import { type A, b }, which loads the module for b', () => {
    assert.deepEqual(loadedBy("import { type A, b } from './ab.ts';\n"), [
      { specifier: './ab.ts', line: 1 },
    ]);
  });

  it('counts import { type A }, whose empty import { } still loads the module', () => {
    assert.deepEqual(loadedBy("import { type A } from './a.ts';\n"), [
      { specifier: './a.ts', line: 1 },
    ]);
  });

  it('leaves out import type and export type, which load nothing', () => {
    assert.deepEqual(
      loadedBy(
        "import type { A } from './a.ts';\nimport type B from './b.ts';\nexport type { C } from './c.ts';\n",
      ),
      [],
    );
  });

  it('leaves out import type * as and export type * from', () => {
    assert.deepEqual(
      loadedBy("import type * as ns from './n.ts';\nexport type * from './m.ts';\n"),
      [],
    );
  });

  it('leaves out an export type after a declaration with braces, on its own line', () => {
    assert.deepEqual(
      loadedBy(
        "export interface Empty {}\nexport type { A } from './a.ts';\nexport class C {}\nexport { b } from './b.ts';\n",
      ),
      [{ specifier: './b.ts', line: 4 }],
    );
  });

  it('counts a default import that is named type', () => {
    assert.deepEqual(loadedBy("import type from './a.ts';\nimport type, { b } from './b.ts';\n"), [
      { specifier: './a.ts', line: 1 },
      { specifier: './b.ts', line: 2 },
    ]);
  });

  it('leaves out import(…), which loads only when it is called', () => {
    assert.deepEqual(loadedBy("const later = () => import('./later.ts');\n"), []);
  });

  it('leaves out an import written in a comment or a string', () => {
    assert.deepEqual(
      loadedBy(
        [
          "// import { a } from './comment.ts';",
          "/* export * from './block.ts'; */",
          'const text = "import { b } from \'./string.ts\'";',
          "const template = `import './template.ts'`;",
          "import { real } from './real.ts';",
          '',
        ].join('\n'),
      ),
      [{ specifier: './real.ts', line: 5 }],
    );
  });

  it('leaves out a package, which is not a module of the folder', () => {
    assert.deepEqual(loadedBy("import { z } from 'zod';\nimport { join } from 'node:path';\n"), []);
  });
});
