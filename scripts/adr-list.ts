// `node scripts/adr-list.ts <full commit id>`: the decision records the change since that commit
// asks its reader for. src/checks/adr-list.ts decides; this shell asks git.

import { adrListArgs, diffArgs, listAdrs } from '../src/checks/adr-list.ts';
import { type AdrFile, isRecordName } from '../src/checks/adr-records.ts';
import { messageOf } from '../src/platform/errors.ts';
import { type Git, gitFailure, runGit } from '../src/workspace/git.ts';

export interface RunDeps {
  git: Git;
  /** The checkout's root. */
  root: string;
  out: (text: string) => void;
  err: (text: string) => void;
}

const FOLDER = 'docs/adr';
// Records read from git at one time: a spawn each, and the folder holds hundreds.
const AT_ONCE = 16;

// The command without the process: 2 for a base that is no commit id, 1 when git fails, else 0.
export const run = async (argv: string[], { git, root, out, err }: RunDeps): Promise<number> => {
  let base: string;
  try {
    ({ base } = adrListArgs(argv));
  } catch (error) {
    err(`${messageOf(error)}\n`);
    return 2;
  }
  const text = async (what: string, args: string[]): Promise<string> => {
    const result = await git(root, args);
    if (result.code !== 0) throw new Error(`git ${what} failed: ${gitFailure(result)}`);
    return result.stdout;
  };
  const paths = (listed: string): string[] => listed.split('\0').filter((path) => path !== '');
  try {
    // Asked by path, not as `<base>:docs/adr`, so that a base without the folder lists nothing and does not fail.
    // `--full-tree` reads the path from the repository's root, not from the folder the command runs in.
    const names = paths(
      await text('ls-tree', [
        'ls-tree',
        '-z',
        '--full-tree',
        '--format=%(path)',
        base,
        '--',
        `${FOLDER}/`,
      ]),
    ).map((path) => path.slice(FOLDER.length + 1));
    const range = `${base}...HEAD`;
    const changed = paths(await text('diff', ['diff', '-z', '--name-only', range]));
    // A record the change adds is read where it stands, so that one the parser refuses shows too.
    const atBase = new Set(names.filter(isRecordName));
    const added = changed
      .filter((path) => path.startsWith(`${FOLDER}/`))
      .map((path) => path.slice(FOLDER.length + 1))
      .filter((name) => !name.includes('/') && isRecordName(name) && !atBase.has(name));
    const wanted = [
      ...[...atBase].map((name) => ({ name, rev: base })),
      ...added.map((name) => ({ name, rev: 'HEAD' })),
    ];
    const records: AdrFile[] = [];
    for (let at = 0; at < wanted.length; at += AT_ONCE) {
      records.push(
        ...(await Promise.all(
          wanted.slice(at, at + AT_ONCE).map(async ({ name, rev }) => ({
            name,
            text: await text('show', ['show', `${rev}:${FOLDER}/${name}`]),
          })),
        )),
      );
    }
    const diff = await text('diff', diffArgs(range));
    out(listAdrs({ records, changed, diff }));
    return 0;
  } catch (error) {
    err(`${messageOf(error)}\n`);
    return 1;
  }
};

/** `run` only when the file is the script run (`isMain`), else undefined, so the last line has no branch of its own. */
export const exitCodeWhenMain = async (
  isMain: boolean,
  argv: string[],
  deps: RunDeps,
): Promise<number | undefined> => (isMain ? run(argv, deps) : undefined);

process.exitCode = await exitCodeWhenMain(import.meta.main, process.argv.slice(2), {
  git: runGit,
  root: process.cwd(),
  out: process.stdout.write.bind(process.stdout),
  err: process.stderr.write.bind(process.stderr),
});
