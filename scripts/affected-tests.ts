// `node scripts/affected-tests.ts`: lists the test files the change reaches (ADR 0241), the ones
// `npm run check` runs. The change is the files that differ between the merge base of HEAD with
// origin/main and the working tree, untracked files included. With --untested it lists instead the
// src/ files no unit, property or chaos test imports (ADR 1385a). affected-tests/core.ts decides;
// this shell asks git and reads the files (ADR 0021).

import { join } from 'node:path';
import type { OkGit } from '../src/workspace/worktree-removal-git.ts';
import {
  type Affected,
  affectedArgsOf,
  affectedTests,
  isRealClaudeTest,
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
  // The commit the change starts from, in place of the merge base with origin/main (ADR 0242).
  base?: string;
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

/** The test files the change in the checkout at cwd reaches. */
export const affectedByChange = async (
  { cwd, git, read, base: given }: ChangeOptions,
  isTest?: (path: string, text: string) => boolean,
  reach?: Reach,
): Promise<Affected> => {
  let base = given;
  if (base === undefined) {
    const merged = await git(cwd, ['merge-base', 'HEAD', 'origin/main']);
    if (!merged.ok) {
      return { kind: 'all', why: `no merge base with origin/main: ${firstLine(merged.stderr)}` };
    }
    base = merged.stdout.trim();
  }
  try {
    const [changed, untracked, texts] = await Promise.all([
      output(git, cwd, ['diff', '--name-only', '--no-renames', '-z', base]),
      output(git, cwd, ['ls-files', '-z', '--others', '--exclude-standard']),
      typescriptTexts({ cwd, git, read }),
    ]);
    return affectedTests([...paths(changed), ...paths(untracked)], texts, isTest, reach);
  } catch (error) {
    if (error instanceof UnreadableFile) throw error;
    return { kind: 'all', why: error instanceof Error ? error.message : String(error) };
  }
};

/**
 * The tests against the installed `claude` (ADR 0057) that the change reaches, sorted: every one
 * when it reaches every test file, or with `every`.
 */
export const realClaudeByChange = async (
  options: ChangeOptions,
  every = false,
): Promise<string[]> => {
  const affected = every ? undefined : await affectedByChange(options, isRealClaudeTest);
  if (affected?.kind === 'some') return affected.files;
  const { cwd, git, read } = options;
  const listed = await output(git, cwd, ['ls-files', '-z', '--', 'test/integration/*.test.ts']);
  const opted = await Promise.all(
    paths(listed).map(async (path) => {
      const text = await textOf(read, join(cwd, path));
      return text !== undefined && isRealClaudeTest(path, text) ? [path] : [];
    }),
  );
  return opted.flat().sort();
};

/** The `src/` files of the checkout at cwd that no unit, property or chaos test imports, sorted. */
export const untestedByTree = async (options: ChangeOptions): Promise<string[]> =>
  untestedFiles(await typescriptTexts(options));

// The real git and file reads, for the checkout at cwd.
export const inCheckout = async (cwd: string): Promise<ChangeOptions> => {
  const { readFile } = await import('node:fs/promises');
  const { gitThrough } = await import('../src/workspace/worktree-removal-git.ts');
  const { runGit } = await import('../src/workspace/git.ts');
  return {
    cwd,
    git: gitThrough(runGit),
    read: (path) => readFile(path, 'utf8'),
  };
};

/**
 * affectedByChange with the real git and file reads, for the checkout at cwd, from `base` when
 * given (ADR 0242).
 */
export const affectedInCheckout = async (
  cwd: string,
  base?: string,
  reach?: Reach,
): Promise<Affected> =>
  affectedByChange(
    { ...(await inCheckout(cwd)), ...(base === undefined ? {} : { base }) },
    undefined,
    reach,
  );

const linesOf = (files: readonly string[]): string => files.map((file) => `${file}\n`).join('');

/**
 * What the command line `argv` (without node and the script) makes the script print for the
 * checkout at cwd, which `checkout` reads. With --real-claude, the tests against the installed
 * claude the change reaches, as CI runs them on a pull request; with --all too, every one, as the
 * nightly run does. With --untested, the src/ files no unit, property or chaos test imports (ADR
 * 1385a), whatever the change.
 */
export const printedFor = async (
  argv: readonly string[],
  cwd: string,
  checkout: (cwd: string) => Promise<ChangeOptions>,
): Promise<string> => {
  const args = affectedArgsOf(argv);
  const options = await checkout(cwd);
  if (args.realClaude) return linesOf(await realClaudeByChange(options, args.all));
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
