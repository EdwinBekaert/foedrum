// A git over commits held in memory as whole file snapshots, for engine tests that run brewers who
// commit files, without a process: a fake brewer commits the files it writes, and the
// red proof, the testsUnchanged guard and the test map read them back through the commands below,
// with the diffs worked out from the snapshots. Any other command, option or form of revision
// throws, naming the command, so a test through this fake learns at once when the engine starts
// asking git something new.
//
// Beside commitGraphGit (commit-graph-git.ts), which holds each commit's diff as text: there each
// fake brewer would write its diff by hand beside its files, and a diff over several commits lists a
// file once per commit, where git lists it once.
//
// What it understands, after any `-c key=value` pairs and `--literal-pathspecs`:
// - a revision as a commit id, `refs/heads/<branch>`, `<rev>^` or `<rev>:<path>` (cat-file);
// - `ls-tree [-r] [-l] [-z] [--full-tree] [--name-only] <rev> [-- <paths>]`, every file of the
//   snapshot, `-l` with the size in bytes before the tab as git pads it; a path that ends in `/`
//   names the files directly in that folder;
// - `cat-file blob <blob or rev:path>`, `cat-file -t <rev:path>` and `cat-file --batch`, which
//   answers each blob id on stdin with `<id> blob <size>`, the text and a line feed, or `<id> missing`;
// - `ls-files -z <pathspecs>` in a worktree `worktreeAt` places at a commit;
// - `diff A B [-- <pathspecs>]` or `diff A..B` with `--unified=0` (the default too), `--name-only`,
//   `--name-status`, `--diff-filter=D` and `-z`, and the options that only keep git's own
//   settings out (`--no-color`, `--no-ext-diff`, `--no-textconv`, `--text`, `--no-renames`,
//   `--src-prefix=a/`, `--dst-prefix=b/`); with `--color=always` the lines are coloured as git
//   colours them (bold headers, cyan hunk headers, green added lines, red removed ones), and no
//   line is painted as moved, whatever `--color-moved` says;
// - `rev-list [--first-parent] [--parents] A..B`, newest first;
// - `log [--no-show-signature] [--first-parent] --format=%h %s A..B`, as rev-list lists them;
// - `merge-base A B` and `merge-base --is-ancestor A B`, along first parents: a history without
//   merges, which is all `commit` makes.
// A pathspec is a path, or `:(literal)<path>` or `:(glob)<glob>`, matched as git matches it, with `/`.

import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import type { Git, GitResult } from '../../src/workspace/git.ts';

export interface SnapshotCommit {
  parents: readonly string[];
  subject: string;
  /** Every file of the commit, by path, with its text. */
  files: Readonly<Record<string, string>>;
}

export interface SnapshotGit {
  git: Git;
  /** Makes a commit of `files` on top of `parent` (its files, these replacing or adding), and its id. */
  commit(
    parent: string | undefined,
    files: Readonly<Record<string, string>>,
    subject: string,
  ): string;
  /** Points `refs/heads/<branch>` at `sha`. */
  setBranch(branch: string, sha: string): void;
  /** The commit `rev` names, or undefined. */
  resolve(rev: string): string | undefined;
  /** The commit with this id. */
  get(sha: string): SnapshotCommit | undefined;
  /** The subjects of `sha` and every commit before it on its first-parent line, newest first. */
  subjects(sha: string): string[];
}

const sha1 = (text: string): string => createHash('sha1').update(text).digest('hex');
const blobOf = (text: string): string => sha1(`blob ${text}`);
const done = (stdout: string): GitResult => ({ code: 0, stdout, stderr: '' });
const fatal = (message: string): GitResult => ({
  code: 128,
  stdout: '',
  stderr: `fatal: ${message}\n`,
});

const linesOf = (text: string): string[] => {
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
};

const ESC = '\u001b';
/** One line as git colours it under `--color=always`: the colour's escape, the text and a reset. */
const painted = (colour: string, text: string, on: boolean): string =>
  on ? `${ESC}[${colour}m${text}${ESC}[m` : text;

/**
 * The hunks of `--unified=0` from `before` to `after`, by their longest common subsequence,
 * coloured when `colour` is set.
 */
function hunks(before: readonly string[], after: readonly string[], colour: boolean): string {
  const rows = before.length;
  const cols = after.length;
  const common: number[][] = Array.from({ length: rows + 1 }, () =>
    Array<number>(cols + 1).fill(0),
  );
  for (let i = rows - 1; i >= 0; i--) {
    for (let j = cols - 1; j >= 0; j--) {
      const row = common[i] ?? [];
      row[j] =
        before[i] === after[j]
          ? (common[i + 1]?.[j + 1] ?? 0) + 1
          : Math.max(common[i + 1]?.[j] ?? 0, row[j + 1] ?? 0);
    }
  }
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < rows || j < cols) {
    if (i < rows && j < cols && before[i] === after[j]) {
      i++;
      j++;
      continue;
    }
    // A run of changed lines, up to the next common one.
    const [fromI, fromJ] = [i, j];
    while ((i < rows || j < cols) && !(i < rows && j < cols && before[i] === after[j])) {
      const down = common[i + 1]?.[j] ?? 0;
      const right = common[i]?.[j + 1] ?? 0;
      if (j >= cols || (i < rows && down >= right)) i++;
      else j++;
    }
    const removed = before.slice(fromI, i);
    const added = after.slice(fromJ, j);
    const range = (start: number, count: number) =>
      count === 1 ? `${start + 1}` : `${count === 0 ? start : start + 1},${count}`;
    out.push(
      `${painted('36', `@@ -${range(fromI, removed.length)} +${range(fromJ, added.length)} @@`, colour)}\n`,
    );
    out.push(
      ...removed.map((line) => `${painted('31', `-${line}`, colour)}\n`),
      ...added.map((line) => `${painted('32', `+${line}`, colour)}\n`),
    );
  }
  return out.join('');
}

/** The options each command takes; any other is one the fake does not know. */
const OPTIONS: Readonly<Record<string, readonly string[]>> = {
  'ls-tree': ['-r', '-l', '-z', '--full-tree', '--name-only'],
  'cat-file': ['-t', '--batch'],
  'ls-files': ['-z'],
  diff: [
    '--color=always',
    '--color-moved=blocks',
    '--color-moved-ws=allow-indentation-change',
    '--no-color',
    '--no-ext-diff',
    '--no-textconv',
    '--text',
    '--no-renames',
    '--unified=0',
    '--src-prefix=a/',
    '--dst-prefix=b/',
    '--no-relative',
    '--name-only',
    '--name-status',
    '--diff-filter=D',
    '-z',
  ],
  'rev-list': ['--first-parent', '--parents'],
  log: ['--no-show-signature', '--first-parent', '--format=%h %s'],
  'merge-base': ['--is-ancestor'],
};

/** A revision as the fake reads one: a commit id or a branch, and the first parent of either. */
const REVISION = /^(?:[0-9a-f]{40}|refs\/heads\/[\w/-]+)\^?$/;

/**
 * Whether `path` is one a pathspec names; under `--literal-pathspecs` every spec is a path, its
 * magic too.
 */
const named = (path: string, specs: readonly string[], literal: boolean): boolean =>
  specs.length === 0 ||
  specs.some((spec) => {
    if (literal) return path === spec;
    if (spec.startsWith(':(glob)')) return posix.matchesGlob(path, spec.slice(':(glob)'.length));
    return path === (spec.startsWith(':(literal)') ? spec.slice(':(literal)'.length) : spec);
  });

export const snapshotGit = (
  options: {
    /** The commit a worktree's files are at, by its folder, for `ls-files`. */
    worktreeAt?: (cwd: string) => string | undefined;
  } = {},
): SnapshotGit => {
  const commits = new Map<string, SnapshotCommit>();
  /** Whether the command being answered came with `--literal-pathspecs`. */
  let literal = false;
  const branches = new Map<string, string>();

  const resolve = (rev: string): string | undefined => {
    if (rev.endsWith('^')) return commits.get(resolve(rev.slice(0, -1)) ?? '')?.parents[0];
    if (rev.startsWith('refs/heads/')) return branches.get(rev.slice('refs/heads/'.length));
    return commits.has(rev) ? rev : undefined;
  };

  /** Every commit `from` reaches, itself too. */
  const reach = (from: string): Set<string> => {
    const seen = new Set<string>();
    const todo = [from];
    for (let at = todo.pop(); at !== undefined; at = todo.pop()) {
      if (seen.has(at)) continue;
      seen.add(at);
      todo.push(...(commits.get(at)?.parents ?? []));
    }
    return seen;
  };

  const filesAt = (rev: string): Readonly<Record<string, string>> | undefined => {
    const sha = resolve(rev);
    return sha === undefined ? undefined : commits.get(sha)?.files;
  };

  const lsTree = (args: string[]): GitResult => {
    const stop = args.indexOf('--');
    const [rev = ''] = (stop < 0 ? args : args.slice(0, stop)).filter(
      (arg) => !arg.startsWith('-'),
    );
    const specs = stop < 0 ? [] : args.slice(stop + 1);
    const files = filesAt(rev);
    if (files === undefined) return fatal(`not a tree object: ${rev}`);
    const end = args.includes('-z') ? '\0' : '\n';
    // A spec that ends in `/` names the files directly in that folder, as git lists a folder.
    const inFolder = (path: string, spec: string) =>
      spec.endsWith('/') && path.startsWith(spec) && !path.slice(spec.length).includes('/');
    const paths = Object.keys(files)
      .filter(
        (path) =>
          specs.length === 0 ||
          specs.some((spec) => inFolder(path, spec) || named(path, [spec], literal)),
      )
      .sort();
    const size = (path: string) =>
      args.includes('-l') ? ` ${String(Buffer.byteLength(files[path] ?? '')).padStart(7)}` : '';
    return done(
      paths
        .map((path) =>
          args.includes('--name-only')
            ? `${path}${end}`
            : `100644 blob ${blobOf(files[path] ?? '')}${size(path)}\t${path}${end}`,
        )
        .join(''),
    );
  };

  /** The text of the blob with this id in any commit. */
  const blobText = (id: string): string | undefined => {
    for (const commit of commits.values()) {
      const found = Object.values(commit.files).find((each) => blobOf(each) === id);
      if (found !== undefined) return found;
    }
    return undefined;
  };

  /** `cat-file --batch`: each id on stdin answered with its size line and text, or `missing`. */
  const catBatch = (stdin: string): GitResult =>
    done(
      stdin
        .split('\n')
        .filter((id) => id !== '')
        .map((id) => {
          const text = blobText(id);
          return text === undefined
            ? `${id} missing\n`
            : `${id} blob ${Buffer.byteLength(text)}\n${text}\n`;
        })
        .join(''),
    );

  const catFile = (args: string[]): GitResult => {
    const [kind = '', object = ''] = args;
    const [rev, path] = object.includes(':') ? object.split(':', 2) : [undefined, undefined];
    let text: string | undefined;
    if (rev !== undefined && path !== undefined) text = filesAt(rev)?.[path];
    else {
      for (const commit of commits.values()) {
        text ??= Object.values(commit.files).find((each) => blobOf(each) === object);
      }
    }
    if (text === undefined) return fatal(`Not a valid object name ${object}`);
    return done(kind === '-t' ? 'blob\n' : text);
  };

  const lsFiles = (cwd: string, args: string[]): GitResult => {
    const at = options.worktreeAt?.(cwd);
    if (at === undefined) return fatal('not a git repository');
    const stop = args.indexOf('--');
    const specs = (stop < 0 ? args : args.slice(stop + 1)).filter((arg) => !arg.startsWith('-'));
    const files = filesAt(at) ?? {};
    return done(
      Object.keys(files)
        .filter((path) => named(path, specs, literal))
        .sort()
        .map((path) => `${path}\0`)
        .join(''),
    );
  };

  const diff = (args: string[]): GitResult => {
    const stop = args.indexOf('--');
    const [first = '', second] = (stop < 0 ? args : args.slice(0, stop)).filter(
      (arg) => !arg.startsWith('-'),
    );
    // `A B` or the range `A..B`.
    const [from = '', to = ''] = second === undefined ? first.split('..') : [first, second];
    const colour = args.includes('--color=always');
    const specs = stop < 0 ? [] : args.slice(stop + 1);
    const before = filesAt(from);
    const after = filesAt(to);
    if (before === undefined) return fatal(`bad revision '${from}'`);
    if (after === undefined) return fatal(`bad revision '${to}'`);
    const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])]
      .filter((path) => before[path] !== after[path] && named(path, specs, literal))
      .filter((path) => !args.includes('--diff-filter=D') || after[path] === undefined)
      .sort();
    const end = args.includes('-z') ? '\0' : '\n';
    if (args.includes('--name-only')) return done(changed.map((path) => `${path}${end}`).join(''));
    if (args.includes('--name-status')) {
      const status = (path: string) =>
        before[path] === undefined ? 'A' : after[path] === undefined ? 'D' : 'M';
      return done(changed.map((path) => `${status(path)}${end}${path}${end}`).join(''));
    }
    return done(
      changed
        .map((path) => {
          const [old, now] = [before[path], after[path]];
          const head = [`diff --git a/${path} b/${path}`];
          if (old === undefined) head.push('new file mode 100644');
          if (now === undefined) head.push('deleted file mode 100644');
          head.push(
            `--- ${old === undefined ? '/dev/null' : `a/${path}`}`,
            `+++ ${now === undefined ? '/dev/null' : `b/${path}`}`,
          );
          return (
            head.map((line) => `${painted('1', line, colour)}\n`).join('') +
            hunks(linesOf(old ?? ''), linesOf(now ?? ''), colour)
          );
        })
        .join(''),
    );
  };

  const revList = (args: string[]): GitResult => {
    const [range = ''] = args.filter((arg) => !arg.startsWith('-'));
    const [fromRev = '', toRev = ''] = range.split('..');
    const from = resolve(fromRev);
    const to = resolve(toRev);
    if (from === undefined || to === undefined) return fatal(`bad revision '${range}'`);
    const hidden = reach(from);
    const listed: string[] = [];
    if (args.includes('--first-parent')) {
      for (let sha: string | undefined = to; sha !== undefined && !hidden.has(sha); ) {
        listed.push(sha);
        sha = commits.get(sha)?.parents[0];
      }
    } else {
      const inRange = [...reach(to)].filter((sha) => !hidden.has(sha));
      listed.push(...inRange.sort((a, b) => (reach(a).has(b) ? -1 : reach(b).has(a) ? 1 : 0)));
    }
    const line = (sha: string) =>
      args.includes('--parents') ? [sha, ...(commits.get(sha)?.parents ?? [])].join(' ') : sha;
    return done(listed.map((sha) => `${line(sha)}\n`).join(''));
  };

  const mergeBase = (args: string[]): GitResult => {
    const [a = '', b = ''] = args
      .filter((arg) => !arg.startsWith('-'))
      .map((rev) => resolve(rev) ?? '');
    if (!commits.has(a) || !commits.has(b)) return fatal('Not a valid commit name');
    if (args.includes('--is-ancestor'))
      return { code: reach(b).has(a) ? 0 : 1, stdout: '', stderr: '' };
    const ofA = reach(a);
    for (let sha: string | undefined = b; sha !== undefined; sha = commits.get(sha)?.parents[0]) {
      if (ofA.has(sha)) return done(`${sha}\n`);
    }
    return { code: 1, stdout: '', stderr: '' };
  };

  const git: Git = async (cwd, all, callOptions) => {
    const args = [...all];
    literal = false;
    while (args[0] === '-c' || args[0] === '--literal-pathspecs') {
      if (args[0] === '--literal-pathspecs') literal = true;
      args.splice(0, args[0] === '-c' ? 2 : 1);
    }
    const [verb = '', ...rest] = args;
    const unknown = () => new Error(`the snapshot git does not know: git ${all.join(' ')}`);
    // Its options and revisions, before the `--` that ends them.
    const stop = rest.indexOf('--');
    const before = stop < 0 ? rest : rest.slice(0, stop);
    const known = OPTIONS[verb] ?? [];
    if (before.some((arg) => arg.startsWith('-') && !known.includes(arg))) throw unknown();
    const ranged = verb === 'rev-list' || verb === 'log';
    const revisions = before
      .filter((arg) => !arg.startsWith('-'))
      .filter((arg) => verb !== 'cat-file' || arg !== 'blob')
      .flatMap((arg) => {
        if (ranged || verb === 'diff') return arg.split('..');
        if (verb === 'cat-file') return arg.includes(':') ? [arg.split(':')[0] ?? ''] : [];
        return verb === 'ls-files' ? [] : [arg];
      });
    if (revisions.some((rev) => !REVISION.test(rev))) throw unknown();
    if (verb === 'cat-file' && !['blob', '-t', '--batch'].includes(before[0] ?? ''))
      throw unknown();
    if (ranged && !before.some((arg) => /^[^-].*\.\.[^.]/.test(arg))) throw unknown();
    switch (verb) {
      case 'ls-tree':
        return lsTree(rest);
      case 'cat-file':
        return before[0] === '--batch' ? catBatch(callOptions?.stdin ?? '') : catFile(rest);
      case 'ls-files':
        return lsFiles(cwd, rest);
      case 'diff':
        return diff(rest);
      case 'rev-list':
        return revList(rest);
      case 'log': {
        // Without its format, git prints each commit over several lines, which the fake does not.
        if (!before.includes('--format=%h %s')) throw unknown();
        const listed = revList(rest);
        if (listed.code !== 0) return listed;
        const lines = listed.stdout.split('\n').filter((sha) => sha !== '');
        return done(
          lines.map((sha) => `${sha.slice(0, 7)} ${commits.get(sha)?.subject ?? ''}\n`).join(''),
        );
      }
      case 'merge-base':
        return mergeBase(rest);
      default:
        throw unknown();
    }
  };

  return {
    git,
    commit(parent, files, subject) {
      const base = parent === undefined ? {} : (commits.get(parent)?.files ?? {});
      const commit = {
        parents: parent === undefined ? [] : [parent],
        subject,
        files: { ...base, ...files },
      };
      const sha = sha1(JSON.stringify(commit));
      commits.set(sha, commit);
      return sha;
    },
    setBranch: (branch, sha) => {
      branches.set(branch, sha);
    },
    resolve,
    get: (sha) => commits.get(sha),
    subjects(sha) {
      const out: string[] = [];
      for (let at: string | undefined = sha; at !== undefined; at = commits.get(at)?.parents[0]) {
        out.push(commits.get(at)?.subject ?? '');
      }
      return out;
    },
  };
};
