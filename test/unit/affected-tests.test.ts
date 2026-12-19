// The shell of scripts/affected-tests.ts, with git and the file reads injected.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { affectedByChange, untestedByTree } from '../../scripts/affected-tests.ts';
import type { OkGit, OkGitResult } from '../../src/workspace/worktree-removal-git.ts';
import {
  checkoutOf,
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

// What node's readFile throws, by its code; the message is left without the path, so a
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
    assert.deepEqual(await affectedByChange({ cwd, git, read: readNear }, 'direct'), {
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

// Brewery 325-1's green #6: a green passed at `passed`, main was merged in at `merged`, bringing a
// change to a file that reaches every test, and the batch then changed one src file.
describe('affectedByChange from a passing green with a merge of main after it', () => {
  const passed = 'c'.repeat(40);
  const merged = 'd'.repeat(40);
  const reachesAll = 'scripts/affected-tests/core.ts';
  const since = `diff --name-only --no-renames -z ${passed}`;
  const mainSince = `diff --name-only --no-renames -z ${passed}...${merged}`;
  const notMain = `diff --name-only --no-renames -z ${merged}`;
  // The batch's own change by the passing green, from the base of main that tree holds.
  const batchByPassed = `diff --name-only --no-renames -z ${merged}...${passed}`;
  const checkout = (answers: Record<string, OkGitResult>) =>
    fakeGit({
      [UNTRACKED]: ok(''),
      [TYPESCRIPT]: ok(z(...Object.keys(files))),
      [batchByPassed]: ok(''),
      ...answers,
    }).git;

  it('leaves out a file only main changed, so a reach-everything file of main runs no extra test', async () => {
    const git = checkout({
      [since]: ok(z(reachesAll, 'src/cli/new.ts')),
      [mainSince]: ok(z(reachesAll)),
      [notMain]: ok(z('src/cli/new.ts')),
    });
    assert.deepEqual(await affectedByChange({ cwd, git, read, base: passed, merged }), {
      kind: 'some',
      files: ['test/unit/new.test.ts'],
    });
  });

  it('keeps a file both main and the batch changed', async () => {
    const git = checkout({
      [since]: ok(z(reachesAll, 'src/cli/format.ts')),
      [mainSince]: ok(z(reachesAll, 'src/cli/format.ts')),
      [notMain]: ok(z('src/cli/format.ts')),
    });
    assert.deepEqual(await affectedByChange({ cwd, git, read, base: passed, merged }), {
      kind: 'some',
      files: ['test/unit/status.test.ts'],
    });
  });

  it("keeps a file main changed whose merged text differs from main's", async () => {
    // The batch changed format.ts before the passing green: the merge of main's change into it is
    // text no green tested yet.
    const git = checkout({
      [since]: ok(z('src/cli/format.ts')),
      [mainSince]: ok(z('src/cli/format.ts')),
      [notMain]: ok(z('src/cli/format.ts', 'src/cli/status.ts')),
    });
    assert.deepEqual(await affectedByChange({ cwd, git, read, base: passed, merged }), {
      kind: 'some',
      files: ['test/unit/status.test.ts'],
    });
  });

  it("keeps a file the batch changed before the passing green when the merge took main's text", async () => {
    // format.ts: the batch changed it before the passing green, main changed it too, and the merge
    // resolved it as main's, so the batch's change is gone and status.test.ts may fail now.
    const git = checkout({
      [since]: ok(z('src/cli/format.ts', 'src/cli/new.ts')),
      [mainSince]: ok(z('src/cli/format.ts')),
      [batchByPassed]: ok(z('src/cli/format.ts')),
      [notMain]: ok(z('src/cli/new.ts')),
    });
    assert.deepEqual(await affectedByChange({ cwd, git, read, base: passed, merged }), {
      kind: 'some',
      files: ['test/unit/new.test.ts', 'test/unit/status.test.ts'],
    });
  });

  it('keeps a file the batch deleted before the passing green that the merge brought back as main has it', async () => {
    const git = checkout({
      [since]: ok(z('src/cli/status.ts', 'src/cli/new.ts')),
      [mainSince]: ok(z('src/cli/status.ts')),
      [batchByPassed]: ok(z('src/cli/status.ts')),
      [notMain]: ok(z('src/cli/new.ts')),
    });
    assert.deepEqual(await affectedByChange({ cwd, git, read, base: passed, merged }), {
      kind: 'some',
      files: ['test/unit/new.test.ts', 'test/unit/status.test.ts'],
    });
  });

  it('runs every test file, saying why, when the change main brought cannot be read', async () => {
    const git = checkout({
      [since]: ok(z('src/cli/new.ts')),
      [mainSince]: { ok: false, stdout: '', stderr: 'fatal: no merge base\n' },
      [notMain]: ok(z('src/cli/new.ts')),
    });
    const affected = await affectedByChange({ cwd, git, read, base: passed, merged });
    assert.equal(affected.kind, 'all');
    assert.match((affected as { why: string }).why, /git diff failed: fatal: no merge base/);
  });
});

// Inside Claude Code's sandbox, a protected name the checkout lacks (`.mcp.json`, `.bashrc`,
// `.claude/hooks`) is covered by a character device like /dev/null, which git lists as untracked: it
// is the sandbox's placeholder, no change of the batch (#1957).
describe('affectedByChange with the sandbox placeholders of a checkout', () => {
  const placed: Record<string, string> = {
    ...files,
    'test/unit/mcp.test.ts': "readFileSync('.mcp.json');\n",
    'test/unit/shell.test.ts': "readFileSync('.bashrc');\n",
  };
  const readPlaced = async (path: string): Promise<string | undefined> =>
    Object.entries(placed).find(([name]) => join(cwd, name) === path)?.[1];
  const placeholders = ['.bashrc', '.claude/hooks', '.mcp.json'].map((name) => join(cwd, name));
  const aDevice = async (path: string): Promise<boolean> => placeholders.includes(path);

  // git's answers for a change with no tracked file in it, `untracked` listed as untracked.
  const gitWith = (tracked: string[], untracked: string[]) =>
    fakeGit({
      [DIFF]: ok(z(...tracked)),
      [UNTRACKED]: ok(z(...untracked)),
      [TYPESCRIPT]: ok(z(...Object.keys(placed))),
    }).git;

  it('reaches no test file when the only untracked paths are character devices', async () => {
    const git = gitWith([], ['.mcp.json']);
    assert.deepEqual(
      await affectedByChange({ cwd, git, read: readPlaced, base, isCharacterDevice: aDevice }),
      { kind: 'some', files: [] },
    );
  });

  it('leaves every untracked character device out of the change, and keeps an untracked file beside them', async () => {
    const git = gitWith([], ['.bashrc', '.claude/hooks', '.mcp.json', 'src/cli/new.ts']);
    assert.deepEqual(
      await affectedByChange({ cwd, git, read: readPlaced, base, isCharacterDevice: aDevice }),
      { kind: 'some', files: ['test/unit/new.test.ts'] },
    );
  });

  it('asks about each untracked path by its absolute path, and about no tracked one', async () => {
    const asked: string[] = [];
    const git = gitWith(['src/cli/format.ts'], ['.mcp.json', 'src/cli/new.ts']);
    await affectedByChange({
      cwd,
      git,
      read: readPlaced,
      base,
      isCharacterDevice: async (path) => {
        asked.push(path);
        return aDevice(path);
      },
    });
    assert.deepEqual(asked.sort(), [join(cwd, '.mcp.json'), join(cwd, 'src/cli/new.ts')].sort());
  });

  it('keeps an untracked path that is not a character device in the change: regression test', async () => {
    const git = gitWith([], ['.mcp.json']);
    const aFile = async () => false;
    assert.deepEqual(
      await affectedByChange({ cwd, git, read: readPlaced, base, isCharacterDevice: aFile }),
      { kind: 'some', files: ['test/unit/mcp.test.ts'] },
    );
  });

  it('keeps a tracked change in the change, whatever the device check says of its path: regression test', async () => {
    const git = gitWith(['.mcp.json'], []);
    assert.deepEqual(
      await affectedByChange({ cwd, git, read: readPlaced, base, isCharacterDevice: aDevice }),
      { kind: 'some', files: ['test/unit/mcp.test.ts'] },
    );
  });
});

// node scripts/affected-tests.ts --untested: the src files no unit, property or chaos test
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
