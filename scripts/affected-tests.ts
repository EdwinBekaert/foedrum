// `node scripts/affected-tests.ts`: lists the test files the change reaches, the ones
// `npm run check` runs. The change is the files that differ between the merge base of HEAD with
// origin/main and the working tree, untracked files included. With --untested it lists instead the
// src/ files no unit, property or chaos test imports. affected-tests/core.ts decides; this shell
// asks git and reads the files.

import { join } from 'node:path';
import type { OkGit } from '../src/workspace/worktree-removal-git.ts';
import {
  type Affected,
  affectedArgsOf,
  affectedTests,
  type Reach,
  untestedFiles,
} from './affected-tests/core.ts';

export interface ChangeOptions {
  // The checkout's root; git's paths are relative to it.
  cwd: string;
  git: OkGit;
  // A file's text by its absolute path; undefined, or a throw with code ENOENT, when it is not
  // there. Any other error is an unreadable file, which fails the run.
  read: (path: string) => Promise<string | undefined>;
  // The commit the change starts from, in place of the merge base with origin/main.
  base?: string;
  // The base of main the tip holds: a file main changed between the base it held at `base` and this
  // one is left out when the tip holds it as main has it.
  merged?: string;
  // Whether the file at an absolute path is a character device, which the sandbox puts in place of
  // a protected name the checkout lacks (`.mcp.json`, `.bashrc`): an untracked one is no change.
  isCharacterDevice?: (path: string) => Promise<boolean>;
}

const paths = (stdout: string): string[] => stdout.split('\0').filter((path) => path !== '');

const firstLine = (text: string): string => text.split(/\r?\n/)[0] ?? '';

// The output of a git call, or an error naming it and git's first line when it failed.
const output = async (git: OkGit, cwd: string, args: string[]): Promise<string> => {
  const { ok, stdout, stderr } = await git(cwd, args);
  if (!ok) throw new Error(`git ${args[0]} failed: ${firstLine(stderr)}`);
  return stdout;
};

// A file that is there but cannot be read: never taken for a file that is not there.
class UnreadableFile extends Error {}

// A file's text, undefined only when it is not there (ENOENT); any other read error fails the run,
// naming the file and the error.
const textOf = async (read: ChangeOptions['read'], path: string): Promise<string | undefined> => {
  try {
    return await read(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new UnreadableFile(`cannot read ${path}: ${(error as Error).message}`, { cause: error });
  }
};

// Every TypeScript file of the working tree by its path; a file listed but gone from the working
// tree (deleted, not staged) is left out.
const typescriptTexts = async ({ cwd, git, read }: ChangeOptions): Promise<Map<string, string>> => {
  const listed = await output(git, cwd, [
    'ls-files',
    '-z',
    '--cached',
    '--others',
    '--exclude-standard',
    '--',
    '*.ts',
  ]);
  const texts = new Map<string, string>();
  await Promise.all(
    paths(listed).map(async (path) => {
      const text = await textOf(read, join(cwd, path));
      if (text !== undefined) texts.set(path, text);
    }),
  );
  return texts;
};

/**
 * The files main changed between the base `base` holds and `merged` that the batch never changed:
 * not by `base`, against the base of main it holds, and not since, as the working tree holds each
 * as `merged` has it. A file the batch changed before `base` stays in even when a merge took
 * main's text, since the tests that read it then ran the batch's.
 */
const onlyMainChanged = async (
  git: OkGit,
  cwd: string,
  base: string,
  merged: string,
): Promise<Set<string>> => {
  const [main, before, apart] = await Promise.all([
    output(git, cwd, ['diff', '--name-only', '--no-renames', '-z', `${base}...${merged}`]),
    output(git, cwd, ['diff', '--name-only', '--no-renames', '-z', `${merged}...${base}`]),
    output(git, cwd, ['diff', '--name-only', '--no-renames', '-z', merged]),
  ]);
  const ours = new Set([...paths(before), ...paths(apart)]);
  return new Set(paths(main).filter((path) => !ours.has(path)));
};

/**
 * The test files the change in the checkout at cwd reaches; with `merged`, the files only main
 * changed since `base` left out.
 */
export const affectedByChange = async (
  { cwd, git, read, base: given, merged, isCharacterDevice }: ChangeOptions,
  reach?: Reach,
): Promise<Affected> => {
  let base = given;
  if (base === undefined) {
    const mergeBase = await git(cwd, ['merge-base', 'HEAD', 'origin/main']);
    if (!mergeBase.ok) {
      return { kind: 'all', why: `no merge base with origin/main: ${firstLine(mergeBase.stderr)}` };
    }
    base = mergeBase.stdout.trim();
  }
  try {
    const [changed, mainOnly, untracked, texts] = await Promise.all([
      output(git, cwd, ['diff', '--name-only', '--no-renames', '-z', base]),
      merged === undefined ? new Set<string>() : onlyMainChanged(git, cwd, base, merged),
      output(git, cwd, ['ls-files', '-z', '--others', '--exclude-standard']),
      typescriptTexts({ cwd, git, read }),
    ]);
    const own = paths(changed).filter((path) => !mainOnly.has(path));
    const placeholders = new Set<string>();
    await Promise.all(
      paths(untracked).map(async (path) => {
        if (await isCharacterDevice?.(join(cwd, path))) placeholders.add(path);
      }),
    );
    const added = paths(untracked).filter((path) => !placeholders.has(path));
    return affectedTests([...own, ...added], texts, reach);
  } catch (error) {
    if (error instanceof UnreadableFile) throw error;
    return { kind: 'all', why: error instanceof Error ? error.message : String(error) };
  }
};

/** The `src/` files of the checkout at cwd that no unit, property or chaos test imports, sorted. */
export const untestedByTree = async (options: ChangeOptions): Promise<string[]> =>
  untestedFiles(await typescriptTexts(options));

// The real git and file reads, for the checkout at cwd.
export const inCheckout = async (cwd: string): Promise<ChangeOptions> => {
  const { lstat, readFile } = await import('node:fs/promises');
  const { gitThrough } = await import('../src/workspace/worktree-removal-git.ts');
  const { runGit } = await import('../src/workspace/git.ts');
  return {
    cwd,
    git: gitThrough(runGit),
    read: (path) => readFile(path, 'utf8'),
    isCharacterDevice: async (path) => {
      try {
        return (await lstat(path)).isCharacterDevice();
      } catch (error) {
        // An untracked file gone since git listed it is no placeholder.
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
        throw error;
      }
    },
  };
};

const linesOf = (files: readonly string[]): string => files.map((file) => `${file}\n`).join('');

/**
 * What the command line `argv` (without node and the script) makes the script print for the
 * checkout at cwd, which `checkout` reads: the test files the change reaches, or with --untested
 * the src/ files no unit, property or chaos test imports, whatever the change.
 */
export const printedFor = async (
  argv: readonly string[],
  cwd: string,
  checkout: (cwd: string) => Promise<ChangeOptions>,
): Promise<string> => {
  const args = affectedArgsOf(argv);
  const options = await checkout(cwd);
  if (args.untested) return linesOf(await untestedByTree(options));
  const affected = await affectedByChange(options);
  return affected.kind === 'all' ? `every test file: ${affected.why}\n` : linesOf(affected.files);
};

/**
 * Writes `printedFor` of the command line only when the file is the script run (`isMain`), so the
 * script's last line has no branch of its own and both cases run under a test.
 */
export const printWhenMain = async (
  isMain: boolean,
  argv: readonly string[],
  cwd: string,
  write: (text: string) => unknown,
  checkout: (cwd: string) => Promise<ChangeOptions>,
): Promise<void> => {
  if (isMain) write(await printedFor(argv, cwd, checkout));
};

await printWhenMain(
  import.meta.main,
  process.argv.slice(2),
  process.cwd(),
  process.stdout.write.bind(process.stdout),
  inCheckout,
);
