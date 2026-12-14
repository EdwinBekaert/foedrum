// A fake git over a history with merges, for the secret scan's range: a log
// or rev-list of `<tip> ^<since> ^<parent>` shows what a real git would, the commits reachable from
// the tip and from none of the excluded ones, so a test sees which commits a scan reads. A commit it
// does not hold fails a log, rev-list or diff after `--end-of-options` as git does, a bad object
// with code 128, and `cat-file -e` of one exits 1.

import type { Git, GitOptions, GitResult } from '../../src/workspace/git.ts';

export interface HistoryCommit {
  sha: string;
  /** Empty for the root; two or more for a merge, whose last parent is the base it brought in. */
  parents: readonly string[];
  /** What the commit adds to which file: for a merge, what its resolution adds to its last parent. */
  file?: string;
  added?: string;
  /** The clone lacks the commit's file contents: a patch read of it fails, lazy fetching being off. */
  blobless?: boolean;
}

export interface Read {
  kind: 'messages' | 'headers' | 'patches';
  /** The commits the read showed, newest first. */
  shown: string[];
}

/** What git prints of a partial clone's missing blob when lazy fetching is off. */
const LAZY_FETCH_OFF = 'warning: lazy fetching disabled; some objects may not be available';

const ok = (stdout = ''): GitResult => ({ code: 0, stdout, stderr: '' });
const unexpected: GitResult = { code: 2, stdout: '', stderr: 'unexpected call' };

const diffOf = ({ file, added }: HistoryCommit): string =>
  file === undefined
    ? ''
    : `diff --git a/${file} b/${file}\n--- /dev/null\n+++ b/${file}\n@@ -0,0 +1 @@\n+${added}\n`;

const headerOf = ({ sha }: HistoryCommit): string =>
  `commit ${sha}\nauthor B <b@example.com> 1792484716 +0200\ncommitter B <b@example.com> 1792484716 +0200\n\n    Add\n`;

/**
 * A git over `commits`, newest first, the tip the first. It answers `rev-parse` with the tip, `log`
 * and `rev-list --merges --parents` over a range, and `diff` of a merge against its last parent; it
 * records each read of the commits' messages, headers and patches.
 */
export const mergedHistoryGit = (commits: readonly HistoryCommit[]) => {
  const reads: Read[] = [];
  const calls: { cwd: string; args: readonly string[]; options: GitOptions | undefined }[] = [];
  const byName = new Map(commits.map((commit) => [commit.sha, commit]));
  const reachable = (from: readonly string[]): Set<string> => {
    const seen = new Set<string>();
    const pending = [...from];
    for (let sha = pending.pop(); sha !== undefined; sha = pending.pop()) {
      if (seen.has(sha)) continue;
      seen.add(sha);
      pending.push(...(byName.get(sha)?.parents ?? []));
    }
    return seen;
  };
  const git: Git = async (cwd, args, options) => {
    calls.push({ cwd, args, options });
    if (args[0] === 'rev-parse') return ok(`${commits[0]?.sha}\n`);
    if (args[0] === 'cat-file') {
      const asked = args.at(-1) ?? '';
      return args.includes('-e') && !byName.has(asked) ? { code: 1, stdout: '', stderr: '' } : ok();
    }
    const end = args.indexOf('--end-of-options');
    if (end < 0) return unexpected;
    const range = args.slice(end + 1);
    const missing = range.map((arg) => arg.replace(/^\^/, '')).find((sha) => !byName.has(sha));
    if (missing !== undefined) {
      return { code: 128, stdout: '', stderr: `fatal: bad object ${missing}\n` };
    }
    if (args[0] === 'diff') {
      const merge = byName.get(args.at(-1) ?? '');
      return merge === undefined ? ok() : ok(diffOf(merge));
    }
    const wanted = reachable(range.filter((arg) => !arg.startsWith('^')));
    const left = reachable(range.filter((arg) => arg.startsWith('^')).map((arg) => arg.slice(1)));
    const shown = commits.filter(({ sha }) => wanted.has(sha) && !left.has(sha));
    if (args[0] === 'rev-list') {
      const merges = shown.filter(({ parents }) => parents.length > 1);
      return ok(merges.map(({ sha, parents }) => `${sha} ${parents.join(' ')}\n`).join(''));
    }
    if (args[0] !== 'log') return unexpected;
    if (args.includes('--patch')) {
      const own = shown.filter(({ parents }) => parents.length < 2);
      reads.push({ kind: 'patches', shown: own.map(({ sha }) => sha) });
      if (own.some(({ blobless }) => blobless === true)) {
        return {
          code: 128,
          stdout: '',
          stderr: `${LAZY_FETCH_OFF}\nfatal: could not read a blob\n`,
        };
      }
      return ok(own.map((commit) => `\0${commit.sha}\n\n${diffOf(commit)}`).join(''));
    }
    if (args.includes('--format=raw')) {
      reads.push({ kind: 'headers', shown: shown.map(({ sha }) => sha) });
      return ok(shown.map(headerOf).join('\n'));
    }
    reads.push({ kind: 'messages', shown: shown.map(({ sha }) => sha) });
    return ok(shown.map(({ sha }) => `\0${sha}\nAdd\n`).join(''));
  };
  return { git, reads, calls };
};
