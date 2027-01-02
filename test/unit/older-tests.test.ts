// The older test files a change reaches (#1612): the paths of the Maltster's map, the relative
// imports of a test file, and the base's test files that a change to those paths reaches, on plain
// data: no git, no repository.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  capOlderTests,
  HUB_SHARE,
  importedPaths,
  mapPaths,
  olderTestsReaching,
} from '../../src/checks/older-tests.ts';
import type { EffectiveModule } from '../../src/checks/test-map.ts';
import type { TestMapModule } from '../../src/schemas/test-map.ts';

const web: TestMapModule = {
  name: 'web',
  code: ['web/src/**'],
  tests: { paths: ['web/test/**'] },
  testReport: { format: 'junit', path: 'web/test-results.xml' },
  coverage: 'none',
};
const inline: TestMapModule = {
  name: 'lib',
  code: ['lib/**'],
  tests: { inline: true },
  testReport: { format: 'tap', path: 'lib/report.tap' },
  coverage: 'none',
};
const modules: EffectiveModule[] = [web, inline].map((module) => ({ module, added: false }));

describe('mapPaths: the paths of the Maltster’s map', () => {
  it('reads the path of each line with its lines and its reason, under any heading', () => {
    const map = [
      '# Map: the Gauger’s older tests',
      '',
      '## Code',
      '',
      '- web/src/api.ts:40-72 — prints each batch’s line',
      '- web/src/cli.ts — the entry point, a whole file',
      '',
      '## Tests',
      '',
      '- web/test/api.test.ts:3,9-12 — pins the line',
    ].join('\n');
    assert.deepEqual(mapPaths(map), ['web/src/api.ts', 'web/src/cli.ts', 'web/test/api.test.ts']);
  });

  it('reads a line without the list dash, and a path in backticks', () => {
    const map = ['web/src/api.ts:1-2 — one', '- `web/src/cli.ts:5` — two'].join('\n');
    assert.deepEqual(mapPaths(map), ['web/src/api.ts', 'web/src/cli.ts']);
  });

  it('names a path once, in the order the map first names it', () => {
    const map = ['- b/two.ts:1 — x', '- a/one.ts:1 — y', '- b/two.ts:9 — z'].join('\n');
    assert.deepEqual(mapPaths(map), ['b/two.ts', 'a/one.ts']);
  });

  it('names no path for the frontmatter, a heading, prose or the closing word', () => {
    const map = [
      '---',
      '{"status":"done","summary":"Mapped web/src/api.ts — and more","assumptions":[]}',
      '---',
      '',
      '# Map — the order',
      'Places below are grouped by heading — each says why.',
      '',
      'done',
    ].join('\n');
    assert.deepEqual(mapPaths(map), []);
  });

  it('names no path for a plain word before the dash, as in a bullet that opens with a label', () => {
    const map = [
      '- Choice — parse this text, or have the Maltster write a list',
      'Note — the guard stays as it is',
      '- `Security` — what the order lets in',
      '- web/src/api.ts:1 — a real place',
    ].join('\n');
    assert.deepEqual(mapPaths(map), ['web/src/api.ts']);
  });

  it('reads a path that has a dot but no folder, and one with a folder but no dot', () => {
    const map = ['- package.json — the manifest', '- scripts/Makefile — the build'].join('\n');
    assert.deepEqual(mapPaths(map), ['package.json', 'scripts/Makefile']);
  });

  // The line forms the Maltsters write, taken from the archived maps (#1749).
  const forms: [form: string, line: string, paths: string[]][] = [
    [
      'lines with a space after the comma',
      'src/engine/fold.ts:158, 258 — why',
      ['src/engine/fold.ts'],
    ],
    [
      'a range and a list of lines',
      '- src/engine/fold.ts:610-640, 700, 710-12 — why',
      ['src/engine/fold.ts'],
    ],
    ['two paths joined by and', 'src/a.ts and src/b.ts — why', ['src/a.ts', 'src/b.ts']],
    [
      'two paths with lines joined by and',
      '- src/a.ts:12 and src/b.ts:3, 9 — why',
      ['src/a.ts', 'src/b.ts'],
    ],
    ['two paths joined by a comma', '- src/a.ts, src/b.ts — why', ['src/a.ts', 'src/b.ts']],
    [
      'three paths joined by commas and and',
      'src/a.ts, src/b.ts and src/c.ts — why',
      ['src/a.ts', 'src/b.ts', 'src/c.ts'],
    ],
    [
      'two paths in backticks joined by and',
      '- `src/a.ts` and `src/b.ts:4` — why',
      ['src/a.ts', 'src/b.ts'],
    ],
    ['a word in brackets after the path', 'src/new.ts (new) — why', ['src/new.ts']],
    ['a word in brackets after the lines', '- src/new.ts:1-9 (new) — why', ['src/new.ts']],
    [
      'a path in backticks with a word in brackets',
      '- `src/new.ts` (new file) — why',
      ['src/new.ts'],
    ],
  ];
  for (const [form, line, paths] of forms) {
    it(`reads ${form}: ${line}`, () => {
      assert.deepEqual(mapPaths(line), paths);
    });
  }

  it('reads each path of a line with several, in the order of the map, once each', () => {
    const map = ['- src/b.ts and src/a.ts — x', '- src/a.ts:5, 9 — y', '- src/c.ts (new) — z'].join(
      '\n',
    );
    assert.deepEqual(mapPaths(map), ['src/b.ts', 'src/a.ts', 'src/c.ts']);
  });

  it('names no path for a label with and before the dash: regression test', () => {
    const map = ['- Choice and Note — parse this', '- Reads and writes — both'].join('\n');
    assert.deepEqual(mapPaths(map), []);
  });

  it('reads the path of a line that opens with a star bullet: regression test', () => {
    assert.deepEqual(mapPaths('* web/src/api.ts:1 — a star bullet'), ['web/src/api.ts']);
  });

  it('reads each path of a star bullet with two paths joined by and', () => {
    assert.deepEqual(mapPaths('* src/a.ts and src/b.ts:4 — why'), ['src/a.ts', 'src/b.ts']);
  });

  it('reads a path with square brackets in its name, as a route file has: regression test', () => {
    assert.deepEqual(mapPaths('- web/src/routes/[id].ts:3 — why'), ['web/src/routes/[id].ts']);
  });

  it('reads a path with a folder in round brackets in its name: regression test', () => {
    assert.deepEqual(mapPaths('- web/src/(group)/page.ts — why'), ['web/src/(group)/page.ts']);
  });

  it('names no path when the dash is glued to the path: regression test', () => {
    assert.deepEqual(mapPaths('web/src/api.ts— why'), []);
  });

  it('names no path when the line opens with the dash: regression test', () => {
    assert.deepEqual(mapPaths('— web/src/api.ts — why'), []);
  });

  it('names no path for a path after prose: regression test', () => {
    assert.deepEqual(mapPaths('The guard in web/src/api.ts — why'), []);
  });

  it('names no path for two paths after a word: regression test', () => {
    assert.deepEqual(mapPaths('see web/src/a.ts and web/src/b.ts — why'), []);
  });

  it('names no path for a line that mixes a path with plain words before the dash: regression test', () => {
    assert.deepEqual(mapPaths('web/src/api.ts and the guard — why'), []);
  });
});

describe('importedPaths: the repository paths a test file imports', () => {
  it('resolves relative imports against the file’s folder, as written', () => {
    const text = [
      "import assert from 'node:assert/strict';",
      "import { api } from '../src/api.ts';",
      "import { util } from './util.ts';",
      "import { deep } from '../../shared/deep';",
    ].join('\n');
    assert.deepEqual(importedPaths('web/test/unit/api.test.ts', text), [
      'web/test/src/api.ts',
      'web/test/unit/util.ts',
      'web/shared/deep',
    ]);
  });

  it('reads a bare import, a dynamic import and a require', () => {
    const text = [
      "import './setup.ts';",
      "const lazy = await import('../src/lazy.ts');",
      "const old = require('../src/old.js');",
    ].join('\n');
    assert.deepEqual(importedPaths('web/test/a.test.ts', text), [
      'web/test/setup.ts',
      'web/src/lazy.ts',
      'web/src/old.js',
    ]);
  });

  it('names a path once, in the order first imported', () => {
    const text = [
      "import { b } from './b.ts';",
      "import { a } from './a.ts';",
      "import './b.ts';",
    ].join('\n');
    assert.deepEqual(importedPaths('t/x.test.ts', text), ['t/b.ts', 't/a.ts']);
  });

  it('names no path for a package, a node: import or an import above the root', () => {
    const text = [
      "import test from 'node:test';",
      "import chalk from 'chalk';",
      "import { x } from '../../../outside.ts';",
    ].join('\n');
    assert.deepEqual(importedPaths('t/x.test.ts', text), []);
  });
});

describe('olderTestsReaching: the base’s test files a change reaches', () => {
  const testFiles = new Map([
    ['web/test/api.test.ts', "import { api } from '../src/api.ts';\n"],
    ['web/test/extensionless.test.ts', "import { api } from '../src/api';\n"],
    ['web/test/other.test.ts', "import { cli } from '../src/cli.ts';\n"],
    ['web/test/nothing.test.ts', "import test from 'node:test';\n"],
    ['web/src/api.ts', "import { cli } from './cli.ts';\n"],
    ['lib/inline.ts', "import { api } from '../web/src/api.ts';\n"],
  ]);
  const reach = (touched: string[], foldCase = false) =>
    olderTestsReaching(touched, testFiles, modules, { foldCase });

  it('lists the test files that import a touched file, sorted by path', () => {
    assert.deepEqual(reach(['web/src/api.ts']), [
      'web/test/api.test.ts',
      'web/test/extensionless.test.ts',
    ]);
  });

  it('lists a touched file that is itself a test file', () => {
    assert.deepEqual(reach(['web/test/nothing.test.ts']), ['web/test/nothing.test.ts']);
  });

  it('lists the files that reach any of several touched files, each once', () => {
    // The order is the rank's (#1749); what this pins is which files, and that none repeats.
    const listed = reach(['web/src/api.ts', 'web/src/cli.ts', 'web/test/api.test.ts']);
    assert.deepEqual([...listed].sort(), [
      'web/test/api.test.ts',
      'web/test/extensionless.test.ts',
      'web/test/other.test.ts',
    ]);
    assert.equal(new Set(listed).size, listed.length);
  });

  it('never lists a code file that imports a touched file, nor a file of an inline module', () => {
    assert.deepEqual(reach(['web/src/cli.ts']), ['web/test/other.test.ts']);
    assert.deepEqual(reach(['web/src/api.ts']).includes('lib/inline.ts'), false);
  });

  it('lists nothing for no touched path, or for a file no test imports', () => {
    assert.deepEqual(reach([]), []);
    assert.deepEqual(reach(['web/src/unused.ts']), []);
  });

  it('keeps the case of a path where the file system tells case apart', () => {
    assert.deepEqual(reach(['WEB/SRC/API.TS']), []);
  });

  it('reads the test area in either case where the file system does not tell case apart', () => {
    const upper = new Map([['WEB/TEST/API.TEST.TS', "import { api } from '../src/api.ts';\n"]]);
    assert.deepEqual(olderTestsReaching(['WEB/SRC/API.TS'], upper, modules, { foldCase: true }), [
      'WEB/TEST/API.TEST.TS',
    ]);
  });
});

describe('olderTestsReaching: the rank of the files a change reaches (#1749)', () => {
  // Thirteen test files. `hub.ts` is imported by eleven of them, so a file that reaches the change
  // only through it says little; `rare.ts` and `rare2.ts` are imported by one test file each.
  const hubOnly = Array.from(
    { length: 10 },
    (_, i) => `web/test/a-hub-${String(i).padStart(2, '0')}.test.ts`,
  );
  const named = 'web/test/z-named.test.ts';
  const both = 'web/test/m-rare-and-hub.test.ts';
  const rare = 'web/test/k-rare.test.ts';
  const testFiles = new Map<string, string>([
    ...hubOnly.map((path): [string, string] => [path, "import { hub } from '../src/hub.ts';\n"]),
    [named, "import test from 'node:test';\n"],
    [
      both,
      ["import { hub } from '../src/hub.ts';", "import { rare } from '../src/rare.ts';\n"].join(
        '\n',
      ),
    ],
    [rare, "import { rare2 } from '../src/rare2.ts';\n"],
  ]);
  const touched = ['web/src/hub.ts', 'web/src/rare.ts', 'web/src/rare2.ts', named];
  const ranked = () => olderTestsReaching(touched, testFiles, modules, { foldCase: false });

  it('lists a test file the map names before any file that imports a touched file', () => {
    // By path it would be last.
    assert.equal(ranked()[0], named);
  });

  it('lists a file that imports a rarely imported touched file before one that reaches the change only through a hub', () => {
    const list = ranked();
    const firstHubOnly = Math.min(...hubOnly.map((path) => list.indexOf(path)));
    assert.ok(list.indexOf(rare) >= 0 && list.indexOf(rare) < firstHubOnly, list.join('\n'));
  });

  it('ranks a file that imports a hub and a rarely imported file with the rare ones, not with the hub-only', () => {
    const list = ranked();
    const firstHubOnly = Math.min(...hubOnly.map((path) => list.indexOf(path)));
    assert.ok(list.indexOf(both) >= 0 && list.indexOf(both) < firstHubOnly, list.join('\n'));
  });

  it('lists the hub-only files last, each once, by path', () => {
    assert.deepEqual(ranked().slice(-hubOnly.length), hubOnly);
  });

  it('lists the files by rank, and by path within a rank', () => {
    assert.deepEqual(ranked(), [named, rare, both, ...hubOnly]);
  });
});

describe('olderTestsReaching: where a hub begins (#1749)', () => {
  // Twenty test files, so that the hub share is a whole number of them.
  const total = 20;
  const exact = HUB_SHARE * total;
  const numbered = (prefix: string, count: number) =>
    Array.from(
      { length: count },
      (_, i) => `web/test/${prefix}-${String(i).padStart(2, '0')}.test.ts`,
    );
  const filler = "import test from 'node:test';\n";
  const importing = (...files: string[]) =>
    `${files.map((file) => `import '../src/${file}.ts';`).join('\n')}\n`;

  it('does not count a file that exactly the hub share of the test files import as a hub', () => {
    assert.equal(exact, Math.round(exact), 'the hub share is a whole number of twenty files');
    // `edge.ts` is imported by exactly the share, `hub.ts` by all but two of the files. By path the
    // hub-only files come first; by rank the files that import `edge.ts` do.
    const edgeFiles = numbered('z-edge', exact);
    const hubOnly = numbered('a-hub', total - exact - 2);
    const fillers = numbered('m-filler', 2);
    const testFiles = new Map<string, string>([
      ...edgeFiles.map((path): [string, string] => [path, importing('edge', 'hub')]),
      ...hubOnly.map((path): [string, string] => [path, importing('hub')]),
      ...fillers.map((path): [string, string] => [path, filler]),
    ]);
    assert.equal(testFiles.size, total);
    assert.ok(total - 2 > exact);
    assert.deepEqual(
      olderTestsReaching(['web/src/edge.ts', 'web/src/hub.ts'], testFiles, modules, {
        foldCase: false,
      }),
      [...edgeFiles, ...hubOnly],
    );
  });

  it('counts a file that one more than the hub share of the test files import as a hub', () => {
    // One file imports `rare.ts` and no other test file does, which is under the share.
    assert.equal(exact, Math.round(exact), 'the hub share is a whole number of twenty files');
    assert.ok(1 <= exact);
    const edgeFiles = numbered('a-edge', exact + 1);
    const rare = 'web/test/z-rare.test.ts';
    const fillers = numbered('m-filler', total - edgeFiles.length - 1);
    const testFiles = new Map<string, string>([
      ...edgeFiles.map((path): [string, string] => [path, importing('edge')]),
      [rare, importing('rare')],
      ...fillers.map((path): [string, string] => [path, filler]),
    ]);
    assert.equal(testFiles.size, total);
    assert.deepEqual(
      olderTestsReaching(['web/src/edge.ts', 'web/src/rare.ts'], testFiles, modules, {
        foldCase: false,
      }),
      [rare, ...edgeFiles],
    );
  });
});

describe('capOlderTests: the lines of the list the Gauger reads (#1749)', () => {
  const paths = (count: number) =>
    Array.from({ length: count }, (_, i) => `web/test/t-${String(i).padStart(2, '0')}.test.ts`);

  it('names the first files up to the cap, in their order, and then says how many were left out', () => {
    const lines = capOlderTests(paths(10), 4);
    assert.deepEqual(lines.slice(0, 4), paths(4));
    assert.equal(lines.length, 5);
    assert.match(lines[4] ?? '', /(^|\D)6 more(\D|$)/);
  });

  it('says in the last line that a search finds the files left out, naming no tool', () => {
    const lines = capOlderTests(paths(10), 4);
    assert.match(lines.at(-1) ?? '', /\bsearch\b.*\btouched files\b.*\bfinds them\b/);
    assert.doesNotMatch(lines.at(-1) ?? '', /\b(Grep|Glob)\b/);
  });

  it('counts the files left out, one more past the cap', () => {
    const lines = capOlderTests(paths(5), 4);
    assert.equal(lines.length, 5);
    assert.match(lines[4] ?? '', /(^|\D)1 more(\D|$)/);
  });

  it('names every file and adds no line when the list is as long as the cap', () => {
    assert.deepEqual(capOlderTests(paths(4), 4), paths(4));
  });

  it('names every file and adds no line when the list is shorter than the cap', () => {
    assert.deepEqual(capOlderTests(paths(2), 4), paths(2));
  });

  it('gives no line for no file', () => {
    assert.deepEqual(capOlderTests([], 4), []);
  });
});
