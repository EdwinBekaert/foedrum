// What node scripts/affected-tests.ts prints for its command line, with git and the file reads
// injected, and green's direct reach for a changed helper nothing imports.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { affectedTests, isTestFile } from '../../scripts/affected-tests/core.ts';
import { printedFor } from '../../scripts/affected-tests.ts';
import {
  checkoutOf,
  INTEGRATION,
  MERGE_BASE,
  ok,
  TYPESCRIPT,
  UNTRACKED,
  z,
} from '../helpers/affected-tests-checkout.ts';

const cwd = join('/work', 'tree');
const DIFF = `diff --name-only --no-renames -z ${'c'.repeat(40)}`;

const files: Record<string, string> = {
  'src/cli/tested.ts': 'export const tested = 1;\n',
  'src/cli/lonely.ts': 'export const lonely = 1;\n',
  'test/unit/tested.test.ts': "import '../../src/cli/tested.ts';\n",
  'test/integration/opted.test.ts': "import '../helpers/real-claude.ts';\n",
  'test/integration/plain.test.ts': "import '../../src/cli/tested.ts';\n",
};

const checkout = (answers: Parameters<typeof checkoutOf>[1]) => checkoutOf(files, answers);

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

  it('refuses --real-claude --all, which listed the opted-in integration tests', async () => {
    await assert.rejects(
      printedFor(
        ['--real-claude', '--all'],
        cwd,
        checkout({
          [INTEGRATION]: ok(z('test/integration/plain.test.ts', 'test/integration/opted.test.ts')),
        }),
      ),
      /--real-claude/,
    );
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
