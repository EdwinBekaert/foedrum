// The shell of scripts/affected-tests.ts, with git and the file reads injected (ADR 0021).

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  affectedByChange,
  realClaudeByChange,
  untestedByTree,
} from '../../scripts/affected-tests.ts';
import type { OkGit, OkGitResult } from '../../src/workspace/worktree-removal-git.ts';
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
const base = 'b'.repeat(40);

// git answering each command by its arguments; an unexpected command fails the test.
const fakeGit = (answers: Record<string, OkGitResult>) => {
  const calls: string[] = [];
  const git: OkGit = async (where, args) => {
    assert.equal(where, cwd);
    const key = args.join(' ');
    calls.push(key);
    const answer = answers[key];
    assert.ok(answer, `unexpected git ${key}`);
    return answer;
  };
  return { git, calls };
};

const DIFF = `diff --name-only --no-renames -z ${base}`;

const files: Record<string, string> = {
  'src/cli/format.ts': 'export const format = 1;\n',
  'src/cli/status.ts': "import './format.ts';\n",
  'test/unit/status.test.ts': "import '../../src/cli/status.ts';\n",
  'test/unit/new.test.ts': "import '../../src/cli/new.ts';\n",
  'src/cli/new.ts': '',
};
const read = async (path: string): Promise<string | undefined> =>
  Object.entries(files).find(([name]) => join(cwd, name) === path)?.[1];

// What node's readFile throws, by its code (#151); the message is left without the path, so a
// failure that names the file is the shell's own.
const readError = (code: string): Error =>
  Object.assign(new Error(`${code}: the read was refused`), { code });

// `read`, except that the file `name` throws `error`.
const readThrowing =
  (name: string, error: Error, from = read) =>
  async (path: string): Promise<string | undefined> => {
    if (path === join(cwd, name)) throw error;
    return from(path);
  };

// An error naming the file and carrying the read's own error.
const namesFileAnd = (file: RegExp, reason: RegExp) => (error: unknown) => {
  assert.ok(error instanceof Error);
  assert.match(error.message, file);
  assert.match(error.message, reason);
  return true;
};

describe('affectedByChange', () => {
  it('reaches the test files of the files changed since the merge base, untracked ones included', async () => {
    const { git, calls } = fakeGit({
      [MERGE_BASE]: ok(`${base}\n`),
      [DIFF]: ok(z('src/cli/format.ts')),
      [UNTRACKED]: ok(z('src/cli/new.ts', 'test/unit/new.test.ts')),
      [TYPESCRIPT]: ok(z(...Object.keys(files), 'src/cli/gone.ts')),
    });
    assert.deepEqual(await affectedByChange({ cwd, git, read }), {
      kind: 'some',
      files: ['test/unit/new.test.ts', 'test/unit/status.test.ts'],
    });
    assert.deepEqual(calls.slice(0, 1), [MERGE_BASE]);
  });

  it("reaches only the test files closest to the change when asked for green's reach (ADR 0540)", async () => {
    // format.ts has a closest test; status.test.ts reaches it only through status.ts.
    const near: Record<string, string> = {
      ...files,
      'test/unit/format.test.ts': "import '../../src/cli/format.ts';\n",
    };
    const readNear = async (path: string): Promise<string | undefined> =>
      Object.entries(near).find(([name]) => join(cwd, name) === path)?.[1];
    const { git } = fakeGit({
      [MERGE_BASE]: ok(`${base}\n`),
      [DIFF]: ok(z('src/cli/format.ts')),
      [UNTRACKED]: ok(z('src/cli/new.ts', 'test/unit/new.test.ts')),
      [TYPESCRIPT]: ok(z(...Object.keys(near))),
    });
    assert.deepEqual(await affectedByChange({ cwd, git, read: readNear }, undefined, 'direct'), {
      kind: 'some',
      files: ['test/unit/format.test.ts', 'test/unit/new.test.ts'],
    });
  });

  it('runs every test file, saying why, when there is no merge base with origin/main', async () => {
    const { git } = fakeGit({
      [MERGE_BASE]: {
        ok: false,
        stdout: '',
        stderr: 'fatal: Not a valid object name origin/main\n',
      },
    });
    const affected = await affectedByChange({ cwd, git, read });
    assert.equal(affected.kind, 'all');
    assert.match(
      (affected as { why: string }).why,
      /no merge base with origin\/main: fatal: Not a valid object name origin\/main/,
    );
  });

  it('runs every test file, saying why, when a git call fails', async () => {
    const { git } = fakeGit({
      [MERGE_BASE]: ok(`${base}\n`),
      [DIFF]: { ok: false, stdout: '', stderr: 'fatal: bad object\n' },
      [UNTRACKED]: ok(''),
      [TYPESCRIPT]: ok(''),
    });
    const affected = await affectedByChange({ cwd, git, read });
    assert.equal(affected.kind, 'all');
    assert.match((affected as { why: string }).why, /git diff failed: fatal: bad object/);
  });

  it('reads the change from the base it is given, never the merge base with origin/main (ADR 0242)', async () => {
    const given = 'e'.repeat(40);
    const { git, calls } = fakeGit({
      [MERGE_BASE]: ok(`${base}
`),
      [DIFF]: ok(''),
      [`diff --name-only --no-renames -z ${given}`]: ok(z('src/cli/format.ts')),
      [UNTRACKED]: ok(''),
      [TYPESCRIPT]: ok(z(...Object.keys(files))),
    });
    assert.deepEqual(await affectedByChange({ cwd, git, read, base: given }), {
      kind: 'some',
      files: ['test/unit/status.test.ts'],
    });
    assert.equal(calls.includes(MERGE_BASE), false);
  });

  const changeOfFormat = () =>
    fakeGit({
      [MERGE_BASE]: ok(`${base}\n`),
      [DIFF]: ok(z('src/cli/format.ts')),
      [UNTRACKED]: ok(''),
      [TYPESCRIPT]: ok(z(...Object.keys(files))),
    }).git;

  it('fails, naming the test file and the error, when a test file cannot be read', async () => {
    const unreadable = readThrowing('test/unit/status.test.ts', readError('EACCES'));
    await assert.rejects(
      affectedByChange({ cwd, git: changeOfFormat(), read: unreadable }),
      namesFileAnd(/status\.test\.ts/, /EACCES: the read was refused/),
    );
  });

  it('leaves a test file out when its read says it is not there (ENOENT)', async () => {
    const gone = readThrowing('test/unit/status.test.ts', readError('ENOENT'));
    assert.deepEqual(await affectedByChange({ cwd, git: changeOfFormat(), read: gone }), {
      kind: 'some',
      files: [],
    });
  });
});

// node scripts/affected-tests.ts --untested (#118): the src files no unit, property or chaos test
// imports, from the whole tree and not from a change.
describe('untestedByTree', () => {
  it('lists the src files no test imports, asking git only for the TypeScript files', async () => {
    // No answer for a merge base, a diff or the untracked files: reading a change fails here.
    // gone.ts is listed but not in the working tree, so it is left out.
    const open = checkoutOf(files, {
      [TYPESCRIPT]: ok(z(...Object.keys(files), 'src/cli/gone.ts')),
    });
    const checkout = await open(cwd);
    const calls: string[] = [];
    const git: OkGit = async (at, args) => {
      calls.push(args.join(' '));
      return checkout.git(at, args);
    };
    assert.deepEqual(await untestedByTree({ ...checkout, git }), ['src/cli/format.ts']);
    assert.deepEqual(calls, [TYPESCRIPT]);
  });

  it('lists a src file only a test helper imports, which a test imports in its turn', async () => {
    const helped: Record<string, string> = {
      ...files,
      'src/cli/loaded.ts': 'export const loaded = 1;\n',
      'test/helpers/load.ts': "import '../../src/cli/loaded.ts';\n",
      'test/unit/load.test.ts': "import '../helpers/load.ts';\n",
    };
    const open = checkoutOf(helped, { [TYPESCRIPT]: ok(z(...Object.keys(helped))) });
    assert.deepEqual(await untestedByTree(await open(cwd)), [
      'src/cli/format.ts',
      'src/cli/loaded.ts',
    ]);
  });

  it('lists none when a test imports every src file', async () => {
    const tested: Record<string, string> = {
      ...files,
      'test/unit/format.test.ts': "import '../../src/cli/format.ts';\n",
    };
    const open = checkoutOf(tested, { [TYPESCRIPT]: ok(z(...Object.keys(tested))) });
    assert.deepEqual(await untestedByTree(await open(cwd)), []);
  });

  it('fails, naming git and its first line, when git cannot list the files', async () => {
    const open = checkoutOf(files, {
      [TYPESCRIPT]: { ok: false, stdout: '', stderr: 'fatal: not a git repository\n' },
    });
    await assert.rejects(
      async () => untestedByTree(await open(cwd)),
      /git ls-files failed: fatal: not a git repository/,
    );
  });

  // The Taster's case (#138): an unreadable test file left its src imports on the list.
  it('fails, naming the test file and the error, when a test file cannot be read', async () => {
    const open = checkoutOf(files, { [TYPESCRIPT]: ok(z(...Object.keys(files))) });
    const checkout = await open(cwd);
    const unreadable = readThrowing('test/unit/status.test.ts', readError('EACCES'), checkout.read);
    await assert.rejects(
      untestedByTree({ ...checkout, read: unreadable }),
      namesFileAnd(/status\.test\.ts/, /EACCES: the read was refused/),
    );
  });

  it('leaves a file out of the tree when its read says it is not there (ENOENT)', async () => {
    const open = checkoutOf(files, { [TYPESCRIPT]: ok(z(...Object.keys(files))) });
    const checkout = await open(cwd);
    const gone = readThrowing('test/unit/status.test.ts', readError('ENOENT'), checkout.read);
    // status.test.ts is the only test of status.ts, so with it gone status.ts is untested too.
    assert.deepEqual(await untestedByTree({ ...checkout, read: gone }), [
      'src/cli/format.ts',
      'src/cli/status.ts',
    ]);
  });
});

// The tests against the installed claude (ADR 0057) CI runs: the ones the change reaches, or all.
describe('realClaudeByChange', () => {
  const helper = "import { realClaude } from '../helpers/real-claude.ts';\n";
  const opted: Record<string, string> = {
    ...files,
    'test/integration/runner.test.ts': `${helper}import '../../src/cli/status.ts';\n`,
    'test/integration/nip.test.ts': helper,
    'test/integration/doctor.test.ts': "import '../../src/cli/status.ts';\n",
  };
  const readOpted = async (path: string): Promise<string | undefined> =>
    Object.entries(opted).find(([name]) => join(cwd, name) === path)?.[1];
  const integration = ok(
    z(
      'test/integration/runner.test.ts',
      'test/integration/nip.test.ts',
      'test/integration/doctor.test.ts',
    ),
  );

  it('lists the ones the change reaches', async () => {
    const { git } = fakeGit({
      [MERGE_BASE]: ok(`${base}\n`),
      [DIFF]: ok(z('src/cli/format.ts')),
      [UNTRACKED]: ok(''),
      [TYPESCRIPT]: ok(z(...Object.keys(opted))),
    });
    assert.deepEqual(await realClaudeByChange({ cwd, git, read: readOpted }), [
      'test/integration/runner.test.ts',
    ]);
  });

  it('lists none when the change reaches only tests that do not opt in, so the job skips', async () => {
    // No answer for the full listing: falling back to every opt-in test fails here.
    const { git } = fakeGit({
      [MERGE_BASE]: ok(`${base}\n`),
      [DIFF]: ok(z('src/cli/new.ts')),
      [UNTRACKED]: ok(''),
      [TYPESCRIPT]: ok(z(...Object.keys(opted))),
    });
    assert.deepEqual(await realClaudeByChange({ cwd, git, read: readOpted }), []);
  });

  it('lists every one, sorted, when the change reaches every test file', async () => {
    const { git } = fakeGit({
      [MERGE_BASE]: ok(`${base}\n`),
      [DIFF]: ok(z('package.json')),
      [UNTRACKED]: ok(''),
      [TYPESCRIPT]: ok(z(...Object.keys(opted))),
      [INTEGRATION]: integration,
    });
    assert.deepEqual(await realClaudeByChange({ cwd, git, read: readOpted }), [
      'test/integration/nip.test.ts',
      'test/integration/runner.test.ts',
    ]);
  });

  it('lists every one, asking git for no change, when asked for all', async () => {
    const { git, calls } = fakeGit({ [INTEGRATION]: integration });
    assert.deepEqual(await realClaudeByChange({ cwd, git, read: readOpted }, true), [
      'test/integration/nip.test.ts',
      'test/integration/runner.test.ts',
    ]);
    assert.deepEqual(calls, [INTEGRATION]);
  });

  it('fails, naming the test file and the error, when an integration test cannot be read', async () => {
    const { git } = fakeGit({ [INTEGRATION]: integration });
    const unreadable = readThrowing('test/integration/nip.test.ts', readError('EACCES'), readOpted);
    await assert.rejects(
      realClaudeByChange({ cwd, git, read: unreadable }, true),
      namesFileAnd(/nip\.test\.ts/, /EACCES: the read was refused/),
    );
  });

  it('leaves an integration test out when its read says it is not there (ENOENT)', async () => {
    const { git } = fakeGit({ [INTEGRATION]: integration });
    const gone = readThrowing('test/integration/nip.test.ts', readError('ENOENT'), readOpted);
    assert.deepEqual(await realClaudeByChange({ cwd, git, read: gone }, true), [
      'test/integration/runner.test.ts',
    ]);
  });
});
