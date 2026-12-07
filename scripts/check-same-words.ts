// Proves that a reformat of docs/design/ changed no word: each page, with its line breaks joined
// back, is the text it was at a base commit (ADR 1403).
// `node scripts/check-same-words.ts <full commit id>`

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Git, gitFailure, runGit } from '../src/workspace/git.ts';

export interface RunDeps {
  /** The paths of the Markdown files in docs/design/ now. */
  list: () => string[];
  /** The text of a file at the base commit. */
  before: (path: string) => string;
  /** The text of a file now. */
  after: (path: string) => string;
  out: (text: string) => void;
}

const words = (text: string): string =>
  text
    .split(/\s+/)
    .filter((word) => word !== '')
    .join(' ');

// Whether two texts hold the same words in the same order, whatever their line breaks.
export const sameWords = (before: string, after: string): boolean => words(before) === words(after);

// The base commit the command compares with, from its arguments. A full SHA-1 or SHA-256 id: git
// would read anything else as a revision or an option.
export const sameWordsArgs = (argv: string[]): { base: string } => {
  const [base, ...more] = argv;
  if (base === undefined || more.length > 0) {
    throw new Error('usage: node scripts/check-same-words.ts <full commit id>');
  }
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(base)) {
    throw new Error(`the base must be a full commit id, not ${JSON.stringify(base)}`);
  }
  return { base };
};

// The command without the process: 1 when a page's words changed, else 0.
export const run = ({ list, before, after, out }: RunDeps): number => {
  let code = 0;
  for (const path of list()) {
    if (!sameWords(before(path), after(path))) {
      out(`${path}: the words changed since the base commit\n`);
      code = 1;
    }
  }
  return code;
};

export interface MainDeps {
  git: Git;
  /** The checkout's root. */
  root: string;
  out: (text: string) => void;
}

const gitText = async ({ git, root }: MainDeps, args: string[]): Promise<string> => {
  const result = await git(root, args);
  if (result.code !== 0) throw new Error(`git ${args[0]} failed: ${gitFailure(result)}`);
  return result.stdout;
};

/**
 * run over the Markdown pages git tracks in docs/design/, against the commit in `argv`, only when
 * the file is the script run (`isMain`), else undefined, so the script's last line has no branch
 * of its own and both cases run under a test.
 */
export const exitCodeWhenMain = async (
  isMain: boolean,
  argv: string[],
  deps: MainDeps,
): Promise<number | undefined> => {
  if (!isMain) return undefined;
  const { base } = sameWordsArgs(argv);
  const listed = await gitText(deps, ['ls-files', '-z', '--', 'docs/design']);
  let code = 0;
  for (const path of listed.split('\0').filter((name) => name.endsWith('.md'))) {
    const before = await gitText(deps, ['show', `${base}:${path}`]);
    code |= run({
      list: () => [path],
      before: () => before,
      after: (name) => readFileSync(join(deps.root, name), 'utf8'),
      out: deps.out,
    });
  }
  return code;
};

process.exitCode = await exitCodeWhenMain(import.meta.main, process.argv.slice(2), {
  git: runGit,
  root: process.cwd(),
  out: process.stdout.write.bind(process.stdout),
});
