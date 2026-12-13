// Which test files a changed file that tests read by path reaches, in the forms the core test does
// not pin: a path built under a folder above the file inside a path call, and the near misses of a
// template literal, a quoted folder name or a path that only holds the folder's name (#1819).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { affectedTests } from '../../scripts/affected-tests/core.ts';

const texts = (files: Record<string, string>): Map<string, string> =>
  new Map(Object.entries(files));

describe('affectedTests, a changed file that tests read by path (#1819)', () => {
  const changed = 'test/fixtures/github/events/push.json';

  it('reaches every test file when a template literal builds a folder of the path under one above the file', () => {
    const affected = affectedTests(
      [changed],
      texts({
        'test/unit/events.test.ts': `const read = (dir: string) => new URL(\`../fixtures/\${dir}/push.json\`, import.meta.url);\n`,
      }),
    );
    assert.equal(affected.kind, 'all');
    assert.match((affected as { why: string }).why, /test\/fixtures\/github\/events\/push\.json/);
    assert.match((affected as { why: string }).why, /test\/unit\/events\.test\.ts/);
  });

  it('reaches no test file when a template literal builds the path under a folder that is not above the file', () => {
    const affected = affectedTests(
      [changed],
      texts({
        'test/unit/other.test.ts': `const read = (name: string) => join(root, 'fixtures', 'claude', \`\${name}.json\`);\n`,
        'test/unit/sibling.test.ts': `const read = (name: string) => new URL(\`../fixtures/github-old/\${name}.json\`, import.meta.url);\n`,
      }),
    );
    assert.deepEqual(affected, { kind: 'some', files: [] });
  });

  it('reaches no test file when a template literal outside a path call holds a folder of the path before a placeholder', () => {
    const affected = affectedTests(
      [changed, 'defaults/brewers/gauger.md'],
      texts({
        'test/unit/data.test.ts': `const file = { path: \`defaults/\${name}\`, other: \`test/\${at}.test.ts\`, long: \`fixtures/\${'a'.repeat(9)}\` };\n`,
      }),
    );
    assert.deepEqual(affected, { kind: 'some', files: [] });
  });

  it('reaches no test file when a path call builds a path under the top folder of the path only', () => {
    const affected = affectedTests(
      [changed],
      texts({
        'test/unit/tree.test.ts': `mkdirSync(join(worktree, 'test', \`P\${n}\`), { recursive: true });\n`,
      }),
    );
    assert.deepEqual(affected, { kind: 'some', files: [] });
  });

  it('reaches no test that holds the name of the folder outside a path call', () => {
    const affected = affectedTests(
      ['defaults/brewers/gauger.md'],
      texts({
        'test/unit/command.test.ts': "const command = { name: 'brewers' };\n",
        'test/unit/split.test.ts': "const dir = join(root);\nconst name = 'brewers';\n",
      }),
    );
    assert.deepEqual(affected, { kind: 'some', files: [] });
  });

  it('reaches the test that names a file at the top of a folder, which has no folder above to build under', () => {
    const affected = affectedTests(
      ['defaults/recipes.jsonc'],
      texts({
        'test/unit/recipes.test.ts': "const file = join(root, 'defaults', 'recipes.jsonc');\n",
        'test/unit/other.test.ts': `const file = join(root, 'other', \`\${name}.md\`);\n`,
      }),
    );
    assert.deepEqual(affected, { kind: 'some', files: ['test/unit/recipes.test.ts'] });
  });

  const calls: Record<string, string> = {
    'new URL': "const dir = new URL('brewers', import.meta.url);\n",
    join: "const dir = join(root, 'brewers');\n",
    resolve: "const dir = path.resolve(root, 'brewers');\n",
    'a call that ends in Sync': "const has = existsSync(root, 'brewers');\n",
    readFile: "const text = await readFile(root, 'brewers');\n",
    readdir: "const names = await readdir(root, 'brewers');\n",
  };
  for (const [call, text] of Object.entries(calls)) {
    it(`reaches the test that names the folder as a quoted part of ${call}`, () => {
      const affected = affectedTests(
        ['defaults/brewers/gauger.md'],
        texts({ 'test/unit/reader.test.ts': text, 'test/unit/other.test.ts': 'const x = 1;\n' }),
      );
      assert.deepEqual(affected, { kind: 'some', files: ['test/unit/reader.test.ts'] });
    });
  }

  it('reaches the importers of a module that reads the folder through readFolder, as brewery-files.ts does', () => {
    const affected = affectedTests(
      ['defaults/brewers/gauger.md', 'defaults/recipes/default.jsonc'],
      texts({
        'src/engine/loader.ts': "const brewers = readFolder(root, 'brewers', '.md', prefix);\n",
        'src/engine/recipes-loader.ts': "const kinds = readFolder(root, 'recipes', '.jsonc');\n",
        'src/engine/other.ts': "const names = readFolder(root, 'house-yeast', '.md');\n",
        'test/unit/loading.test.ts': "import { read } from '../../src/engine/loader.ts';\n",
        'test/unit/recipes.test.ts': "import { read } from '../../src/engine/recipes-loader.ts';\n",
        'test/unit/unrelated.test.ts': "import { read } from '../../src/engine/other.ts';\n",
      }),
    );
    assert.deepEqual(affected, {
      kind: 'some',
      files: ['test/unit/loading.test.ts', 'test/unit/recipes.test.ts'],
    });
  });

  it('reaches no test whose path call ends before a block that holds the name of the folder', () => {
    const affected = affectedTests(
      ['defaults/brewers/gauger.md'],
      texts({
        'test/unit/open.test.ts': "if (join(root)) { name = 'brewers'; }\n",
        'test/unit/close.test.ts': "const o = { a: join(root) }, name = 'brewers';\n",
      }),
    );
    assert.deepEqual(affected, { kind: 'some', files: [] });
  });

  for (const quote of ["'", '"']) {
    it(`reaches the test that names a folder above the file as consecutive ${quote}-quoted join parts`, () => {
      const affected = affectedTests(
        ['docs/design/recipes/tasting.md'],
        texts({
          'test/unit/design.test.ts': `const folder = join(root, ${quote}docs${quote}, ${quote}design${quote});\n`,
          'test/unit/other.test.ts': 'const x = 1;\n',
        }),
      );
      assert.deepEqual(affected, { kind: 'some', files: ['test/unit/design.test.ts'] });
    });
  }

  it('reaches the test that names a fixture folder above the file as join parts, which it reads whole', () => {
    const affected = affectedTests(
      [changed],
      texts({
        'test/unit/github.test.ts':
          "const names = readdirSync(join(root, 'fixtures', 'github'), { recursive: true });\n",
        'test/unit/claude.test.ts': "const dir = join(root, 'fixtures', 'claude');\n",
      }),
    );
    assert.deepEqual(affected, { kind: 'some', files: ['test/unit/github.test.ts'] });
  });

  it('reaches only the test that names a folder above the file whole, though it also builds a path under it at run time', () => {
    const affected = affectedTests(
      ['docs/design/recipes/tasting.md'],
      texts({
        'test/unit/sentence-lines.test.ts':
          `const folder = join(root, 'docs', 'design');\nconst paths = readdirSync(folder, { recursive: true }).map((name) => \`docs/design/\${name}\`);\n`,
        'test/unit/other.test.ts': 'const x = 1;\n',
      }),
    );
    assert.deepEqual(affected, { kind: 'some', files: ['test/unit/sentence-lines.test.ts'] });
  });

  it('reaches no text whose path goes on from the folder of the file into another file', () => {
    const affected = affectedTests(
      ['docs/design/security.md', 'defaults/brewers/gauger.md'],
      texts({
        'test/unit/ids.test.ts':
          '// The ids of the state branch (docs/design/engine/state-branch.md).\n',
        'test/unit/brewmaster.test.ts': "const file = 'defaults/brewers/brewmaster.md';\n",
      }),
    );
    assert.deepEqual(affected, { kind: 'some', files: [] });
  });

  it('reaches no importer of a src file that cites a changed page, as the package ships no docs', () => {
    const affected = affectedTests(
      ['docs/design/security.md', 'README.md'],
      texts({
        'src/github/client.ts':
          "// Never holds a token (docs/design/security.md).\nconst name = 'README.md';\n",
        'test/unit/client.test.ts': "import '../../src/github/client.ts';\n",
        'scripts/read-guard.ts': '// What docs/design/security.md asks of a read.\n',
        'test/unit/read-guard.test.ts': "import '../../scripts/read-guard.ts';\n",
      }),
    );
    assert.deepEqual(affected, { kind: 'some', files: ['test/unit/read-guard.test.ts'] });
  });

  it('reaches no test whose join parts go on past the folder above the file into another folder', () => {
    const affected = affectedTests(
      ['docs/design/recipes/tasting.md'],
      texts({
        'test/unit/humans.test.ts':
          "const page = join(root, 'docs', 'design', 'humans', 'a.md');\n",
        'test/unit/adr.test.ts': "const folder = join(root, 'docs', 'adr');\n",
        'test/unit/data.test.ts': "const parts = ['docs', 'design'];\n",
      }),
    );
    assert.deepEqual(affected, { kind: 'some', files: [] });
  });

  it('reaches no test that names the same file name under another folder', () => {
    const affected = affectedTests(
      ['defaults/brewers/gauger.md'],
      texts({ 'test/unit/lenses.test.ts': "const file = 'defaults/lenses/gauger.md';\n" }),
    );
    assert.deepEqual(affected, { kind: 'some', files: [] });
  });
});
