// Real git for the affected tests' shell (ADR 0241): a repository with an origin/main, and a
// change made of a commit, an unstaged edit, a deleted file and an untracked one.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { affectedInCheckout } from '../../scripts/affected-tests.ts';
import { checkTestsIn } from '../../scripts/check.ts';
import { changedTestsIn } from '../../scripts/test-changed.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const git = (cwd: string, args: string[]): string =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

const write = (root: string, files: Record<string, string>): void => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
};

describe('affectedInCheckout with real git', () => {
  let dir: TempDir;
  let repo: string;
  // Every git of the file, affectedInCheckout's included, reads only the test's own
  // configuration: the machine's (a global commit.gpgsign, an excludesFile) takes no part. The
  // file runs in a process of its own.
  const machine = {
    global: process.env.GIT_CONFIG_GLOBAL,
    system: process.env.GIT_CONFIG_NOSYSTEM,
  };
  before(() => {
    dir = makeTempDir('affected');
    const config = join(dir.path, 'gitconfig');
    writeFileSync(config, '[user]\n\tname = Test\n\temail = t@example.com\n');
    process.env.GIT_CONFIG_GLOBAL = config;
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    repo = join(dir.path, 'repo');
    git(dir.path, ['init', '-q', '-b', 'main', repo]);
    write(repo, {
      'src/cli/deep/format.ts': 'export const format = 1;\n',
      'src/cli/status.ts':
        "import { format } from './deep/format.ts';\nexport const status = format;\n",
      'test/unit/cli/status.test.ts': "import { status } from '../../../src/cli/status.ts';\n",
      'test/unit/cli/format.test.ts': "import { format } from '../../../src/cli/deep/format.ts';\n",
      'src/schemas/order.ts': 'export const order = 1;\n',
      'test/unit/order.test.ts': "import { order } from '../../src/schemas/order.ts';\n",
      'src/gone.ts': 'export const gone = 1;\n',
      'test/unit/gone.test.ts': "import { gone } from '../../src/gone.ts';\n",
      'src/still.ts': 'export const still = 1;\n',
      'test/unit/still.test.ts': "import { still } from '../../src/still.ts';\n",
      'test/unit/untouched.test.ts': "import assert from 'node:assert/strict';\n",
    });
    git(repo, ['add', '.']);
    git(repo, ['commit', '-q', '-m', 'Base']);
    git(repo, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
    // Committed, unstaged, deleted and untracked.
    write(repo, { 'src/cli/deep/format.ts': 'export const format = 2;\n' });
    git(repo, ['commit', '-q', '-am', 'Change the format']);
    write(repo, {
      'src/schemas/order.ts': 'export const order = 2;\n',
      'test/unit/new.test.ts': "import assert from 'node:assert/strict';\n",
    });
    rmSync(join(repo, 'src', 'gone.ts'));
  });
  after(() => {
    for (const [name, value] of [
      ['GIT_CONFIG_GLOBAL', machine.global],
      ['GIT_CONFIG_NOSYSTEM', machine.system],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    dir.remove();
  });

  it('reaches the test files of the change since the base it is given (ADR 0242)', async () => {
    // The commit that changed the format: its own change is left out.
    const since = git(repo, ['rev-parse', 'HEAD']).trim();
    assert.deepEqual(await affectedInCheckout(repo, since), {
      kind: 'some',
      files: ['test/unit/gone.test.ts', 'test/unit/new.test.ts', 'test/unit/order.test.ts'],
    });
  });

  it("reaches only the test files closest to the change through test-changed's reader, for green (ADR 0540)", async () => {
    const base = git(repo, ['merge-base', 'HEAD', 'origin/main']).trim();
    // cli/status.test.ts reaches the changed deep/format.ts only through status.ts, and
    // cli/format.test.ts imports it itself.
    assert.deepEqual(await changedTestsIn(repo)(base, 'direct'), {
      kind: 'some',
      files: [
        'test/unit/cli/format.test.ts',
        'test/unit/gone.test.ts',
        'test/unit/new.test.ts',
        'test/unit/order.test.ts',
      ],
    });
  });

  it("reaches the whole chain through npm run check's reader (ADR 0540)", async () => {
    const affected = await checkTestsIn(repo)();
    // cli/status.test.ts reaches the changed deep/format.ts only through status.ts.
    assert.ok(
      affected.kind === 'some' && affected.files.includes('test/unit/cli/status.test.ts'),
      JSON.stringify(affected),
    );
  });

  it('reaches the test files of every kind of change since the merge base, and no other', async () => {
    assert.deepEqual(await affectedInCheckout(repo), {
      kind: 'some',
      files: [
        'test/unit/cli/format.test.ts',
        'test/unit/cli/status.test.ts',
        'test/unit/gone.test.ts',
        'test/unit/new.test.ts',
        'test/unit/order.test.ts',
      ],
    });
  });
});
