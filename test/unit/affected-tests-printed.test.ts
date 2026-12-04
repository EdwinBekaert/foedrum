// What node scripts/affected-tests.ts prints for its command line (#118), with git and the file
// reads injected (ADR 0021), and green's direct reach for a changed helper nothing imports.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { affectedTests, isTestFile } from '../../scripts/affected-tests/core.ts';
import { printedFor } from '../../scripts/affected-tests.ts';
import type { OkGit, OkGitResult } from '../../src/workspace/worktree-removal-git.ts';

const cwd = join('/work', 'tree');
const ok = (stdout: string): OkGitResult => ({ ok: true, stdout, stderr: '' });
const z = (...paths: string[]): string => paths.map((path) => `${path}\0`).join('');

const MERGE_BASE = 'merge-base HEAD origin/main';
const DIFF = `diff --name-only --no-renames -z ${'c'.repeat(40)}`;
const UNTRACKED = 'ls-files -z --others --exclude-standard';
const TYPESCRIPT = 'ls-files -z --cached --others --exclude-standard -- *.ts';
const INTEGRATION = 'ls-files -z -- test/integration/*.test.ts';

const files: Record<string, string> = {
  'src/cli/tested.ts': 'export const tested = 1;\n',
  'src/cli/lonely.ts': 'export const lonely = 1;\n',
  'test/unit/tested.test.ts': "import '../../src/cli/tested.ts';\n",
  'test/integration/opted.test.ts': "import '../helpers/real-claude.ts';\n",
  'test/integration/plain.test.ts': "import '../../src/cli/tested.ts';\n",
};

// The checkout the script reads, with git answering each command by its arguments; an unexpected
// command fails the test.
const checkout = (answers: Record<string, OkGitResult>) => async (where: string) => {
  const git: OkGit = async (at, args) => {
    assert.equal(at, where);
    const answer = answers[args.join(' ')];
    assert.ok(answer, `unexpected git ${args.join(' ')}`);
    return answer;
  };
  return {
    cwd: where,
    git,
    read: async (path: string) =>
      Object.entries(files).find(([name]) => join(where, name) === path)?.[1],
  };
};

describe('printedFor', () => {
  it('prints the src files no test imports with --untested, one per line, asking for no change', async () => {
    const printed = await printedFor(
      ['--untested'],
      cwd,
      checkout({ [TYPESCRIPT]: ok(z(...Object.keys(files))) }),
    );
    assert.equal(printed, 'src/cli/lonely.ts\n');
  });

  it('prints nothing with --untested when a test imports every src file', async () => {
    const printed = await printedFor(
      ['--untested'],
      cwd,
      checkout({ [TYPESCRIPT]: ok(z('src/cli/tested.ts', 'test/unit/tested.test.ts')) }),
    );
    assert.equal(printed, '');
  });

  it('prints every opted-in integration test with --real-claude --all', async () => {
    const printed = await printedFor(
      ['--real-claude', '--all'],
      cwd,
      checkout({
        [INTEGRATION]: ok(z('test/integration/plain.test.ts', 'test/integration/opted.test.ts')),
      }),
    );
    assert.equal(printed, 'test/integration/opted.test.ts\n');
  });

  it('prints the test files the change reaches with no option', async () => {
    const printed = await printedFor(
      [],
      cwd,
      checkout({
        [MERGE_BASE]: ok(`${'c'.repeat(40)}\n`),
        [DIFF]: ok(z('src/cli/tested.ts')),
        [UNTRACKED]: ok(''),
        [TYPESCRIPT]: ok(z(...Object.keys(files))),
      }),
    );
    assert.equal(printed, 'test/unit/tested.test.ts\n');
  });

  it('prints why every test file runs when the change cannot be read', async () => {
    const printed = await printedFor(
      [],
      cwd,
      checkout({ [MERGE_BASE]: { ok: false, stdout: '', stderr: 'fatal: no origin/main\n' } }),
    );
    assert.equal(
      printed,
      'every test file: no merge base with origin/main: fatal: no origin/main\n',
    );
  });

  it('refuses an option it does not know', async () => {
    await assert.rejects(printedFor(['--nope'], cwd, checkout({})), /--nope/);
  });

  it('refuses --untested together with --real-claude, which it would drop', async () => {
    await assert.rejects(
      printedFor(['--untested', '--real-claude'], cwd, checkout({})),
      /--untested.*--real-claude/,
    );
  });

  it('refuses --untested together with --all, which it would drop', async () => {
    await assert.rejects(
      printedFor(['--untested', '--all'], cwd, checkout({})),
      /--untested.*--all/,
    );
  });
});

describe('affectedTests at the direct reach', () => {
  it('reaches no test file for a changed helper that nothing imports', () => {
    const texts = new Map([['test/helpers/unused.ts', 'export const unused = 1;\n']]);
    assert.deepEqual(affectedTests(['test/helpers/unused.ts'], texts, isTestFile, 'direct'), {
      kind: 'some',
      files: [],
    });
  });
});
