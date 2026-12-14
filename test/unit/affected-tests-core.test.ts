// Which test files a change reaches, from file lists and file texts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  affectedArgsOf,
  affectedTests,
  isTestFile,
  untestedFiles,
} from '../../scripts/affected-tests/core.ts';

// A small tree: a CLI file imported by a command module, which one test imports; a schema
// module another test imports; a test that imports nothing of the tree.
const tree = (extra: Record<string, string> = {}): Map<string, string> =>
  new Map(
    Object.entries({
      'src/cli/format.ts': 'export const format = (s: string) => s;\n',
      'src/cli/status.ts': "import { format } from './format.ts';\nexport const status = format;\n",
      'src/schemas/order.ts': "import { z } from 'zod';\nexport const order = z.string();\n",
      'test/unit/status.test.ts':
        "import { it } from 'node:test';\nimport { status } from '../../src/cli/status.ts';\n",
      'test/unit/order.test.ts': "import { order } from '../../src/schemas/order.ts';\n",
      'test/property/fold.test.ts': "import assert from 'node:assert/strict';\n",
      ...extra,
    }),
  );

const some = (...files: string[]) => ({ kind: 'some', files });

describe('isTestFile', () => {
  it('is a .test.ts file under test/unit, test/property or test/chaos, at any depth', () => {
    assert.equal(isTestFile('test/unit/check.test.ts'), true);
    assert.equal(isTestFile('test/unit/engine/fold.test.ts'), true);
    assert.equal(isTestFile('test/property/fold.test.ts'), true);
    assert.equal(isTestFile('test/chaos/shrink.test.ts'), true);
  });

  it('is not an integration test, a helper or a file that is not a test', () => {
    assert.equal(isTestFile('test/integration/demo.test.ts'), false);
    assert.equal(isTestFile('test/helpers/load.ts'), false);
    assert.equal(isTestFile('test/unit/fixture.ts'), false);
    assert.equal(isTestFile('src/unit/x.test.ts'), false);
  });
});

describe('affectedTests', () => {
  it('follows an import chain two files deep to the test at its end', () => {
    assert.deepEqual(
      affectedTests(['src/cli/format.ts'], tree()),
      some('test/unit/status.test.ts'),
    );
  });

  it('leaves out a test file that imports nothing changed', () => {
    const { files } = affectedTests(['src/schemas/order.ts'], tree()) as { files: string[] };
    assert.deepEqual(files, ['test/unit/order.test.ts']);
  });

  it('reaches a changed test file itself', () => {
    assert.deepEqual(
      affectedTests(['test/property/fold.test.ts'], tree()),
      some('test/property/fold.test.ts'),
    );
  });

  it('lists each test file once, sorted, when several changes reach it', () => {
    assert.deepEqual(
      affectedTests(
        // status.test.ts first, so the list comes out sorted only when it is sorted.
        ['test/unit/status.test.ts', 'src/schemas/order.ts', 'src/cli/format.ts'],
        tree(),
      ),
      some('test/unit/order.test.ts', 'test/unit/status.test.ts'),
    );
  });

  for (const path of [
    'package.json',
    'package-lock.json',
    'tsconfig.json',
    'scripts/test-cpu-time.ts',
  ]) {
    it(`reaches every test file when ${path} changed`, () => {
      const affected = affectedTests(['src/cli/format.ts', path], tree());
      assert.equal(affected.kind, 'all');
      assert.match((affected as { why: string }).why, new RegExp(path.replace('.', '\\.')));
    });
  }

  for (const path of [
    'test/fixtures/brew-review/planted-demo/a.json',
    'defaults/recipes/default.jsonc',
    'src/formats/limits.json',
    'biome.json',
    'plugin/skills/status/SKILL.md',
  ]) {
    it(`reaches no test file when a file that is not TypeScript changed and no test names it: ${path}`, () => {
      assert.deepEqual(affectedTests([path], tree()), some());
    });
  }

  describe('a generated schema under schemas/ (#1364)', () => {
    // A test that reads the generated folder, as json-schema.test.ts does, and a helper that reads
    // one generated file, which another test imports.
    const reading = tree({
      'test/unit/json-schema.test.ts':
        "import { join } from 'node:path';\nconst committed = join(import.meta.dirname, '..', '..', 'schemas');\n",
      'test/helpers/event-schema.ts': "export const path = 'schemas/event.json';\n",
      'test/unit/event-schema.test.ts': "import { path } from '../helpers/event-schema.ts';\n",
    });

    it('reaches the test files that read the generated schemas, and not one that imports their source', () => {
      assert.deepEqual(
        affectedTests(['schemas/event.json'], reading),
        some('test/unit/event-schema.test.ts', 'test/unit/json-schema.test.ts'),
      );
    });

    it('reaches no test file when none reads the generated schemas', () => {
      assert.deepEqual(affectedTests(['schemas/event.json'], tree()), some());
    });

    it('reaches the readers of the schemas and the test that names another changed file that is not TypeScript, and no other', () => {
      const texts = new Map([
        ...reading,
        ...tree({ 'test/unit/lint.test.ts': "const config = 'biome.json';\n" }),
      ]);
      assert.deepEqual(
        affectedTests(['schemas/event.json', 'biome.json'], texts),
        some(
          'test/unit/event-schema.test.ts',
          'test/unit/json-schema.test.ts',
          'test/unit/lint.test.ts',
        ),
      );
    });

    it('reaches a test that names the folder in double quotes', () => {
      const texts = tree({
        'test/unit/schemas.test.ts': 'const dir = join(root, "schemas");\n',
      });
      assert.deepEqual(
        affectedTests(['schemas/event.json'], texts),
        some('test/unit/schemas.test.ts'),
      );
    });

    it('reaches no test that names a schema file under src/ or in a folder whose name ends in schemas', () => {
      const texts = tree({
        'test/unit/source.test.ts': "const file = 'src/schemas/order.json';\n",
        'test/unit/other.test.ts': "const file = 'myschemas/order.json';\n",
      });
      assert.deepEqual(affectedTests(['schemas/event.json'], texts), some());
    });

    it('reaches no reader of the generated schemas for a change outside schemas/', () => {
      assert.deepEqual(
        affectedTests(['src/cli/format.ts'], reading),
        some('test/unit/status.test.ts'),
      );
    });
  });

  describe('a schema source under src/schemas/, which the generated schemas are written from (#1833)', () => {
    // The same readers of the generated folder as above: json-schema.test.ts and a test through a
    // helper; order.test.ts imports the source.
    const reading = tree({
      'test/unit/json-schema.test.ts':
        "import { join } from 'node:path';\nconst committed = join(import.meta.dirname, '..', '..', 'schemas');\n",
      'test/helpers/event-schema.ts': "export const path = 'schemas/event.json';\n",
      'test/unit/event-schema.test.ts': "import { path } from '../helpers/event-schema.ts';\n",
    });
    const readers = ['test/unit/event-schema.test.ts', 'test/unit/json-schema.test.ts'];

    for (const reach of ['chain', 'direct'] as const) {
      it(`reaches the readers of the generated schemas and its importers for a change to src/schemas/order.ts alone (${reach})`, () => {
        assert.deepEqual(
          affectedTests(['src/schemas/order.ts'], reading, reach),
          some(...readers, 'test/unit/order.test.ts'),
        );
      });
    }

    it('reaches the readers of the generated schemas for a change to src/schemas/events.ts, which no test imports', () => {
      const texts = new Map([
        ...reading,
        ['src/schemas/events.ts', "import { z } from 'zod';\nexport const event = z.string();\n"],
      ]);
      assert.deepEqual(affectedTests(['src/schemas/events.ts'], texts, 'direct'), some(...readers));
    });

    it('reaches no reader of the generated schemas for a src file outside src/schemas/', () => {
      assert.deepEqual(
        affectedTests(['src/cli/format.ts'], reading, 'direct'),
        some('test/unit/status.test.ts'),
      );
    });
  });

  describe('a changed file that is not TypeScript, which only the tests that name it read (#1819)', () => {
    const prompt = 'defaults/brewers/gauger.md';
    // A test that reads another folder of defaults/, which no change to a brewer prompt reaches.
    const recipes = {
      'test/unit/recipes.test.ts': "const file = 'defaults/recipes/default.jsonc';\n",
    };

    it('reaches the test that names the prompt by its path, and no other', () => {
      const texts = tree({
        'test/unit/gauger.test.ts': "const file = 'defaults/brewers/gauger.md';\n",
        ...recipes,
      });
      assert.deepEqual(affectedTests([prompt], texts), some('test/unit/gauger.test.ts'));
    });

    it('reaches the test that names the folder of the prompt by its path', () => {
      const texts = tree({
        'test/unit/every-brewer.test.ts': "const dir = 'defaults/brewers';\n",
        ...recipes,
      });
      assert.deepEqual(affectedTests([prompt], texts), some('test/unit/every-brewer.test.ts'));
    });

    it('reaches the test that names the folder as path parts, defaults and brewers apart', () => {
      const texts = tree({
        'test/unit/limits.test.ts':
          "const dir = join(import.meta.dirname, '..', '..', 'defaults', 'brewers');\n",
        ...recipes,
      });
      assert.deepEqual(affectedTests([prompt], texts), some('test/unit/limits.test.ts'));
    });

    it('reaches the test that names only the brewers part, under a root it took from a module', () => {
      const texts = tree({
        'test/unit/unchanged.test.ts': "const dir = join(FOEDRUM_DEFAULTS, 'brewers');\n",
        ...recipes,
      });
      assert.deepEqual(affectedTests([prompt], texts), some('test/unit/unchanged.test.ts'));
    });

    it('reaches the test that names the folder in double quotes', () => {
      const texts = tree({ 'test/unit/quoted.test.ts': 'const dir = join(root, "brewers");\n' });
      assert.deepEqual(affectedTests([prompt], texts), some('test/unit/quoted.test.ts'));
    });

    it('reaches no test that names another folder of defaults/ or a folder whose name only holds brewers', () => {
      const texts = tree({
        ...recipes,
        'test/unit/lenses.test.ts': "const dir = join(root, 'defaults', 'lenses');\n",
        'test/unit/old.test.ts': "const dir = join(root, 'old-brewers');\n",
        'test/unit/longer.test.ts': "const dir = 'defaults/brewers-old/gauger.md';\n",
      });
      assert.deepEqual(affectedTests([prompt], texts), some());
    });

    it('reaches no test that names a path part which only starts with brewers, in either quote', () => {
      const texts = tree({
        ...recipes,
        'test/unit/single.test.ts': "const dir = join(root, 'brewers-old');\n",
        'test/unit/double.test.ts': 'const dir = join(root, "brewers2");\n',
      });
      assert.deepEqual(affectedTests([prompt], texts), some());
    });

    it('reaches no test file when no test names the prompt or its folder', () => {
      assert.deepEqual(affectedTests([prompt], tree(recipes)), some());
    });

    it('reaches the tests that name each of several changed prompts, each once, sorted', () => {
      const texts = tree({
        'test/unit/gauger.test.ts': "const file = 'defaults/brewers/gauger.md';\n",
        'test/unit/cellarman.test.ts': "const file = 'defaults/brewers/cellarman.md';\n",
        'test/unit/every-brewer.test.ts': "const dir = 'defaults/brewers';\n",
        ...recipes,
      });
      assert.deepEqual(
        affectedTests([prompt, 'defaults/brewers/cellarman.md'], texts),
        some(
          'test/unit/cellarman.test.ts',
          'test/unit/every-brewer.test.ts',
          'test/unit/gauger.test.ts',
        ),
      );
    });

    it('reaches the test that imports a helper which names the prompt, through the whole chain', () => {
      const texts = tree({
        'test/helpers/prompts.ts': "export const dir = 'defaults/brewers';\n",
        'test/unit/prompts.test.ts': "import { dir } from '../helpers/prompts.ts';\n",
        'test/unit/outer.test.ts': "import '../../src/cli/prompt-user.ts';\n",
        'src/cli/prompt-user.ts': "import { dir } from '../../test/helpers/prompts.ts';\n",
      });
      assert.deepEqual(
        affectedTests([prompt], texts),
        some('test/unit/outer.test.ts', 'test/unit/prompts.test.ts'),
      );
    });

    it('reaches the tests that import a src file which names the prompt folder, for green too', () => {
      const texts = tree({
        'src/engine/prompt-files.ts': "export const dir = join(root, 'brewers');\n",
        'src/engine/prompt-reader.ts': "import { dir } from './prompt-files.ts';\n",
        'test/unit/prompt-reader.test.ts': "import '../../src/engine/prompt-reader.ts';\n",
      });
      assert.deepEqual(
        affectedTests([prompt], texts, 'direct'),
        some('test/unit/prompt-reader.test.ts'),
      );
      assert.deepEqual(
        affectedTests([prompt], texts, 'chain'),
        some('test/unit/prompt-reader.test.ts'),
      );
    });

    it('reaches the tests of a changed prompt together with the tests of a changed TypeScript file', () => {
      const texts = tree({
        'test/unit/gauger.test.ts': "const file = 'defaults/brewers/gauger.md';\n",
        ...recipes,
      });
      assert.deepEqual(
        affectedTests([prompt, 'src/cli/format.ts'], texts),
        some('test/unit/gauger.test.ts', 'test/unit/status.test.ts'),
      );
    });

    it('reaches the test that names a fixture by its path, and no other', () => {
      const texts = tree({
        'test/unit/planted.test.ts':
          "const file = 'test/fixtures/brew-review/planted-demo/a.json';\n",
        'test/unit/other.test.ts': "const file = 'test/fixtures/brew-review/other/a.json';\n",
      });
      assert.deepEqual(
        affectedTests(['test/fixtures/brew-review/planted-demo/a.json'], texts),
        some('test/unit/planted.test.ts'),
      );
    });

    it('reaches the test that names a fixture by a path from its own file, the file part computed', () => {
      const texts = tree({
        'test/unit/issue.test.ts': `const read = (name: string) => new URL(\`../fixtures/github/\${name}.json\`, import.meta.url);\n`,
        'test/unit/claude.test.ts': "const dir = join(root, '..', 'fixtures', 'claude-stream');\n",
      });
      assert.deepEqual(
        affectedTests(['test/fixtures/github/issue.json'], texts),
        some('test/unit/issue.test.ts'),
      );
    });

    it('reaches the test that names the folder of a fixture as path parts', () => {
      const texts = tree({
        'test/unit/claude.test.ts':
          "const dir = join(import.meta.dirname, '..', 'fixtures', 'claude-stream');\n",
        'test/unit/github.test.ts':
          "const dir = join(import.meta.dirname, '..', 'fixtures', 'github');\n",
      });
      assert.deepEqual(
        affectedTests(['test/fixtures/claude-stream/success.jsonl'], texts),
        some('test/unit/claude.test.ts'),
      );
    });

    it('reaches the test that names the plugin skill it reads, and not one that reads another skill', () => {
      const texts = tree({
        'test/unit/skill.test.ts': "const file = 'plugin/skills/status/SKILL.md';\n",
        'test/unit/other-skill.test.ts': "const file = 'plugin/skills/other/SKILL.md';\n",
      });
      assert.deepEqual(
        affectedTests(['plugin/skills/status/SKILL.md'], texts),
        some('test/unit/skill.test.ts'),
      );
    });

    it('reaches the test that names a docs page by its path, and not one that names a page of another folder', () => {
      const texts = tree({
        'test/unit/design.test.ts': "const page = 'docs/design/testing/unit.md';\n",
        'test/unit/other-page.test.ts': "const page = 'docs/design/humans/github.md';\n",
      });
      assert.deepEqual(
        affectedTests(['docs/design/testing/unit.md'], texts),
        some('test/unit/design.test.ts'),
      );
    });

    it('reaches the test that reads docs/design through its join parts for a page two folders below it', () => {
      const texts = tree({
        'test/unit/sentence-lines.test.ts':
          "const folder = join(root, 'docs', 'design');\nconst names = readdirSync(folder, { recursive: true });\n",
        'test/unit/adr.test.ts': "const folder = join(root, 'docs', 'adr');\n",
      });
      assert.deepEqual(
        affectedTests(['docs/design/recipes/tasting.md'], texts, 'direct'),
        some('test/unit/sentence-lines.test.ts'),
      );
    });

    it('reaches the test that names a top-level *.md file, and not one that names another', () => {
      const texts = tree({
        'test/unit/readme.test.ts': "const text = readFileSync(join(root, 'README.md'), 'utf8');\n",
        'test/unit/contributing.test.ts': "const text = readFileSync('CONTRIBUTING.md', 'utf8');\n",
      });
      assert.deepEqual(affectedTests(['README.md'], texts), some('test/unit/readme.test.ts'));
    });

    it('still reaches every test file when a file under scripts/ changed with a brewer prompt: regression test', () => {
      const texts = tree({
        'test/unit/gauger.test.ts': "const file = 'defaults/brewers/gauger.md';\n",
      });
      const affected = affectedTests([prompt, 'scripts/affected-tests/core.ts'], texts);
      assert.equal(affected.kind, 'all');
      assert.match((affected as { why: string }).why, /scripts\/affected-tests\/core\.ts/);
    });

    describe('a fixture folder read by a computed path', () => {
      const changed = 'test/fixtures/git/attempt-worktrees/lifecycle.json';
      // The test names the fixtures folder and its git/ folder, then builds the rest at run time.
      const computed = {
        'test/unit/worktrees.test.ts': `const file = (name: string) => join(import.meta.dirname, '..', 'fixtures', 'git', \`\${name}.json\`);\n`,
      };

      it('reaches every test file, saying why, when a test builds the path under a folder above the changed file', () => {
        const affected = affectedTests([changed], tree(computed));
        assert.equal(affected.kind, 'all');
        assert.match(
          (affected as { why: string }).why,
          /test\/fixtures\/git\/attempt-worktrees\/lifecycle\.json/,
        );
        assert.match((affected as { why: string }).why, /computed/);
      });

      it('reaches every test file for green too, saying why', () => {
        const affected = affectedTests([changed], tree(computed), 'direct');
        assert.equal(affected.kind, 'all');
        assert.match((affected as { why: string }).why, /computed/);
      });

      it('reaches no test file when the test names the folders above the file and then another folder', () => {
        const texts = tree({
          'test/unit/push.test.ts':
            "const file = join(import.meta.dirname, '..', 'fixtures', 'git', 'push', 'a.json');\n",
        });
        assert.deepEqual(affectedTests([changed], texts), some());
      });

      it('reaches the test that names the folder of the file, whose file part it computes, and not every test file', () => {
        const texts = tree({
          'test/unit/worktrees.test.ts': `const file = (name: string) => join(root, 'fixtures', 'git', 'attempt-worktrees', \`\${name}.json\`);\n`,
        });
        assert.deepEqual(affectedTests([changed], texts), some('test/unit/worktrees.test.ts'));
      });
    });
  });

  it('reaches no test file for a change only to docs that no test names', () => {
    assert.deepEqual(
      affectedTests(['docs/adr/0241-x.md', 'docs/design/testing/unit.md', 'README.md'], tree()),
      some(),
    );
  });

  it('leaves out a deleted or moved test file, which is no longer there to run', () => {
    const texts = tree({ 'test/integration/order.test.ts': '' });
    texts.delete('test/unit/order.test.ts');
    assert.deepEqual(
      affectedTests(['test/unit/order.test.ts', 'test/integration/order.test.ts'], texts),
      some(),
    );
  });

  it('reaches the test file that names a TypeScript fixture by its path, and not another', () => {
    const texts = tree({
      'test/unit/processes.test.ts': "const tree = 'test/fixtures/processes/tree.ts';\n",
    });
    assert.deepEqual(
      affectedTests(['test/fixtures/processes/tree.ts'], texts),
      some('test/unit/processes.test.ts'),
    );
  });

  it('reaches no test file for a TypeScript fixture no test names', () => {
    assert.deepEqual(affectedTests(['test/fixtures/processes/tree.ts'], tree()), some());
  });

  it('reaches no test file for a TypeScript file no test imports', () => {
    assert.deepEqual(affectedTests(['test/integration/demo.test.ts'], tree()), some());
  });

  it('reaches the files that still import a deleted file', () => {
    const texts = tree();
    texts.delete('src/cli/format.ts');
    assert.deepEqual(affectedTests(['src/cli/format.ts'], texts), some('test/unit/status.test.ts'));
  });

  it('reaches the test file that imports a changed helper, and not another', () => {
    const texts = tree({
      'test/helpers/build.ts': 'export const build = () => ({});\n',
      'test/unit/build.test.ts': "import { build } from '../helpers/build.ts';\n",
    });
    assert.deepEqual(
      affectedTests(['test/helpers/build.ts'], texts),
      some('test/unit/build.test.ts'),
    );
  });

  it('reaches the test file that imports a changed helper through another helper', () => {
    const texts = tree({
      'test/helpers/inner.ts': 'export const inner = 1;\n',
      'test/helpers/outer.ts': "import { inner } from './inner.ts';\nexport const outer = inner;\n",
      'test/unit/outer.test.ts': "import { outer } from '../helpers/outer.ts';\n",
    });
    assert.deepEqual(
      affectedTests(['test/helpers/inner.ts'], texts),
      some('test/unit/outer.test.ts'),
    );
  });

  it('reaches no test file for a changed helper that no test imports', () => {
    const texts = tree({ 'test/helpers/unused.ts': 'export const unused = 1;\n' });
    assert.deepEqual(affectedTests(['test/helpers/unused.ts'], texts), some());
  });

  it('reaches every test file when a file under scripts/ changed, in a tree with a helper', () => {
    const texts = tree({
      'test/helpers/build.ts': 'export const build = () => ({});\n',
      'test/unit/build.test.ts': "import { build } from '../helpers/build.ts';\n",
    });
    const affected = affectedTests(['scripts/affected-tests/core.ts'], texts);
    assert.equal(affected.kind, 'all');
    assert.match((affected as { why: string }).why, /scripts\/affected-tests\/core\.ts/);
  });

  it('reaches the importers of both paths of a renamed file', () => {
    const texts = tree({
      'src/cli/layout.ts': 'export const format = (s: string) => s;\n',
      'test/unit/layout.test.ts': "import { format } from '../../src/cli/layout.ts';\n",
    });
    texts.delete('src/cli/format.ts');
    assert.deepEqual(
      affectedTests(['src/cli/format.ts', 'src/cli/layout.ts'], texts),
      some('test/unit/layout.test.ts', 'test/unit/status.test.ts'),
    );
  });

  it('follows a dynamic import of a literal path', () => {
    const texts = tree({
      'src/cli/main.ts': "const run = async () => (await import('./status.ts')).status;\n",
      'test/unit/main.test.ts': "await import(\n  '../../src/cli/main.ts'\n);\n",
    });
    assert.deepEqual(
      affectedTests(['src/cli/format.ts'], texts),
      some('test/unit/main.test.ts', 'test/unit/status.test.ts'),
    );
  });

  it('follows multi-line imports, type imports, re-exports and imports for side effects', () => {
    const texts = tree({
      'src/cli/index.ts': "export { status } from './status.ts';\nexport * from './format.ts';\n",
      'src/cli/types.ts': "import type {\n  Order,\n} from '../schemas/order.ts';\n",
      'src/cli/setup.ts': "import './format.ts';\n",
      'test/unit/index.test.ts': "import {\n  status,\n} from '../../src/cli/index.ts';\n",
      'test/unit/types.test.ts': 'import type { X } from "../../src/cli/types.ts";\n',
      'test/unit/setup.test.ts': "import '../../src/cli/setup.ts';\n",
    });
    assert.deepEqual(
      affectedTests(['src/cli/format.ts', 'src/schemas/order.ts'], texts),
      some(
        'test/unit/index.test.ts',
        'test/unit/order.test.ts',
        'test/unit/setup.test.ts',
        'test/unit/status.test.ts',
        'test/unit/types.test.ts',
      ),
    );
  });

  it('does not follow a package import to a file of the same name', () => {
    const texts = tree({ 'zod.ts': '', 'src/zod.ts': '' });
    assert.deepEqual(affectedTests(['zod.ts', 'src/zod.ts'], texts), some());
  });

  it('survives an import cycle', () => {
    const texts = tree({
      'src/a.ts': "import './b.ts';\n",
      'src/b.ts': "import './a.ts';\n",
      'test/unit/a.test.ts': "import '../../src/a.ts';\n",
    });
    assert.deepEqual(affectedTests(['src/b.ts'], texts), some('test/unit/a.test.ts'));
  });
});

describe('affectedTests through the whole chain, as npm run check reads it (#1383)', () => {
  it('reaches a test file through the modules between, when asked for the chain: regression test', () => {
    const texts = tree({ 'test/unit/format.test.ts': "import '../../src/cli/format.ts';\n" });
    assert.deepEqual(
      affectedTests(['src/cli/format.ts'], texts, 'chain'),
      some('test/unit/format.test.ts', 'test/unit/status.test.ts'),
    );
  });
});

describe('affectedTests for green, the files closest to the change (#1383)', () => {
  it('still reaches every test file when package.json changed: regression test', () => {
    assert.equal(affectedTests(['package.json'], tree(), 'direct').kind, 'all');
  });
  it('reaches the test file whose own imports name the changed file, and not one it reaches through another module', () => {
    const texts = tree({
      'test/helpers/status-fixture.ts': "import { status } from '../../src/cli/status.ts';\n",
      'test/unit/fixture.test.ts': "import '../helpers/status-fixture.ts';\n",
    });
    assert.deepEqual(
      affectedTests(['src/cli/status.ts'], texts, 'direct'),
      some('test/unit/status.test.ts'),
    );
    assert.deepEqual(
      affectedTests(['src/cli/format.ts'], texts, 'direct'),
      some('test/unit/fixture.test.ts', 'test/unit/status.test.ts'),
    );
  });

  it('reaches through helpers from a changed helper, and not through a module under src/', () => {
    const texts = tree({
      'test/helpers/base.ts': 'export const base = 1;\n',
      'test/helpers/fixture.ts': "import { base } from './base.ts';\n",
      'test/unit/fixture.test.ts': "import { base } from '../helpers/fixture.ts';\n",
      'src/cli/uses-helper.ts': "import { base } from '../../test/helpers/base.ts';\n",
      'test/unit/through-src.test.ts': "import '../../src/cli/uses-helper.ts';\n",
    });
    assert.deepEqual(
      affectedTests(['test/helpers/base.ts'], texts, 'direct'),
      some('test/unit/fixture.test.ts'),
    );
  });

  it('reaches a test file through several helpers from a changed helper', () => {
    const texts = tree({
      'test/helpers/base.ts': 'export const base = 1;\n',
      'test/helpers/mid.ts': "import { base } from './base.ts';\n",
      'test/helpers/outer.ts': "import { base } from './mid.ts';\n",
      'test/unit/deep.test.ts': "import '../helpers/outer.ts';\n",
      // A test of its own, so the reach through the helpers is not the chain's.
      'test/unit/base.test.ts': "import '../helpers/base.ts';\n",
    });
    assert.deepEqual(
      affectedTests(['test/helpers/base.ts'], texts, 'direct'),
      some('test/unit/base.test.ts', 'test/unit/deep.test.ts'),
    );
  });

  it('reaches the whole chain of a changed file no test imports itself, and only of that file', () => {
    const texts = tree({
      'test/helpers/status-fixture.ts': "import { status } from '../../src/cli/status.ts';\n",
      'test/unit/fixture.test.ts': "import '../helpers/status-fixture.ts';\n",
      'src/cli/order-user.ts': "import '../schemas/order.ts';\n",
      'test/unit/order-user.test.ts': "import '../../src/cli/order-user.ts';\n",
    });
    // format.ts has no closest test; order.ts has one, so its chain (order-user) is not followed.
    assert.deepEqual(
      affectedTests(['src/cli/format.ts', 'src/schemas/order.ts'], texts, 'direct'),
      some('test/unit/fixture.test.ts', 'test/unit/order.test.ts', 'test/unit/status.test.ts'),
    );
  });

  it('reaches the whole chain of a deleted file that a module still imports', () => {
    // format.ts is gone from the tree; status.ts still imports it, and status.test.ts imports status.ts.
    const texts = tree();
    texts.delete('src/cli/format.ts');
    assert.deepEqual(
      affectedTests(['src/cli/format.ts'], texts, 'direct'),
      some('test/unit/status.test.ts'),
    );
  });

  it('reaches the whole chain from the files that read a changed generated schema', () => {
    const texts = tree({
      'src/cli/schema-path.ts': "export const path = 'schemas/event.json';\n",
      'src/cli/schema-user.ts': "import { path } from './schema-path.ts';\n",
      'test/unit/schema-user.test.ts': "import '../../src/cli/schema-user.ts';\n",
    });
    assert.deepEqual(
      affectedTests(['schemas/event.json'], texts, 'direct'),
      some('test/unit/schema-user.test.ts'),
    );
  });

  it("runs the batch's own test files, whatever they import", () => {
    assert.deepEqual(
      affectedTests(['test/property/fold.test.ts', 'src/cli/status.ts'], tree(), 'direct'),
      some('test/property/fold.test.ts', 'test/unit/status.test.ts'),
    );
  });
});

describe('untestedFiles, the src files green finds no test for (#118)', () => {
  it('lists a src file that only a module imports, which no test imports itself', () => {
    // format.ts is imported by status.ts alone; status.test.ts imports status.ts, not format.ts.
    assert.deepEqual(untestedFiles(tree()), ['src/cli/format.ts']);
  });

  it('lists a src file that only a test helper imports, and lists the files sorted', () => {
    const texts = tree({
      'src/cli/loaded.ts': 'export const loaded = 1;\n',
      'src/a-first.ts': 'export const first = 1;\n',
      'test/helpers/load.ts': "import { loaded } from '../../src/cli/loaded.ts';\n",
      'test/unit/load.test.ts': "import '../helpers/load.ts';\n",
    });
    assert.deepEqual(untestedFiles(texts), [
      'src/a-first.ts',
      'src/cli/format.ts',
      'src/cli/loaded.ts',
    ]);
  });

  it('lists a src file that only an integration test imports', () => {
    const texts = tree({
      'src/cli/demo.ts': 'export const demo = 1;\n',
      'test/integration/demo.test.ts': "import '../../src/cli/demo.ts';\n",
    });
    assert.deepEqual(untestedFiles(texts), ['src/cli/demo.ts', 'src/cli/format.ts']);
  });

  it('lists a src file that nothing imports', () => {
    const texts = tree({ 'src/cli/lonely.ts': 'export const lonely = 1;\n' });
    assert.deepEqual(untestedFiles(texts), ['src/cli/format.ts', 'src/cli/lonely.ts']);
  });

  it('leaves out a src file that a unit, a property or a chaos test imports itself', () => {
    const texts = tree({
      'src/engine/fold.ts': 'export const fold = 1;\n',
      'src/engine/shrink.ts': 'export const shrink = 1;\n',
      'test/property/engine-fold.test.ts': "import '../../src/engine/fold.ts';\n",
      'test/chaos/engine-shrink.test.ts': "import '../../src/engine/shrink.ts';\n",
    });
    assert.deepEqual(untestedFiles(texts), ['src/cli/format.ts']);
  });

  it('lists only files under src/, never a script or a helper that no test imports', () => {
    const texts = tree({
      'scripts/tool.ts': 'export const tool = 1;\n',
      'test/helpers/idle.ts': 'export const idle = 1;\n',
    });
    assert.deepEqual(untestedFiles(texts), ['src/cli/format.ts']);
  });

  it("reads an import as green does: a specifier in a test's string counts, as a fixture's does", () => {
    const texts = tree({
      'src/cli/main.ts': 'export const main = 1;\n',
      'test/unit/main.test.ts': "const fixture = `import '../../src/cli/main.ts'`;\n",
    });
    assert.deepEqual(untestedFiles(texts), ['src/cli/format.ts']);
  });

  it('lists none when a test imports every src file', () => {
    const texts = tree({
      'test/unit/format.test.ts': "import '../../src/cli/format.ts';\n",
    });
    assert.deepEqual(untestedFiles(texts), []);
  });

  it('leaves green reaching the whole chain of a file it lists: regression test', () => {
    // format.ts is listed, and green still falls back to the tests of its chain.
    assert.deepEqual(
      affectedTests(['src/cli/format.ts'], tree(), 'direct'),
      some('test/unit/status.test.ts'),
    );
  });
});

describe('affectedArgsOf, the options of node scripts/affected-tests.ts (#118)', () => {
  it('has every option false when the command line has none', () => {
    assert.deepEqual(affectedArgsOf([]), { untested: false });
  });

  it('reads --untested', () => {
    assert.deepEqual(affectedArgsOf(['--untested']), { untested: true });
  });

  it('refuses an option it does not know, naming it', () => {
    assert.throws(() => affectedArgsOf(['--untestd']), /--untestd/);
  });
});
