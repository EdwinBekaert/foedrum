// `node scripts/adr-list.ts <full commit id>`: the decision records the change since that commit
// asks its reader for. src/checks/adr-list.ts decides; this shell asks git.

import { adrListArgs, listAdrs } from '../src/checks/adr-list.ts';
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
// The colours the core tells a written line by: a line git moved keeps `newMoved` or
// `newMovedAlternative` (`--color-moved=zebra` uses no other), whatever the user's own settings say.
const COLOURS = [
  '-c',
  'color.diff.new=green',
  '-c',
  'color.diff.newMoved=bold cyan',
  '-c',
  'color.diff.newMovedAlternative=bold yellow',
];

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
    const names = paths(
      await text('ls-tree', ['ls-tree', '-z', '--format=%(path)', `${base}:${FOLDER}`]),
    );
    const records: AdrFile[] = [];
    const recordNames = names.filter(isRecordName);
    for (let at = 0; at < recordNames.length; at += AT_ONCE) {
      const batch = recordNames.slice(at, at + AT_ONCE);
      records.push(
        ...(await Promise.all(
          batch.map(async (name) => ({
            name,
            text: await text('show', ['show', `${base}:${FOLDER}/${name}`]),
          })),
        )),
      );
    }
    const range = `${base}...HEAD`;
    const changed = paths(await text('diff', ['diff', '-z', '--name-only', range]));
    const diff = await text('diff', [
      ...COLOURS,
      'diff',
      '--color=always',
      '--color-moved=zebra',
      '--no-ext-diff',
      '--no-textconv',
      range,
    ]);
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
