// A git that reads a small commit graph held in memory, for tests of what a plan reads of a
// repository's history without a process: `log`, `rev-list`, `show`/`diff-tree` and `diff` of
// known commits, and `merge-base --is-ancestor`. A revision the graph does not hold is refused in
// git's words with code 128, and a `merge-base` of fewer than two revisions with its usage and code
// 129. Any other command, and one of these with no revision to read, answers as a plain stub does: a
// log line or a one-file diff.
//
// What it understands of a command, after any `-c key=value` pairs:
// - a revision range as `A..B`, or `B ^A`; `--first-parent`, `--no-merges` and `--reverse`;
// - `--format=<text>` (or `--pretty=format:<text>`) with %H, %h, %s, %P and %n, which `log` and
//   `rev-list` print per commit, and `show` once;
// - `-p`/`--patch` (the commit's diff after its line), `--name-only` (its file names after it);
// - `diff A B`, `diff A^ B` for one commit's own change, and `--name-only` or `--name-status`, each
//   with or without `-z`.

import type { Git, GitResult } from '../../src/workspace/git.ts';

/** A commit of the graph: its parents (the first is the line it is on), subject and diff. */
export interface GraphCommit {
  parents: readonly string[];
  subject: string;
  /** Its own change, as `git diff` prints it: a `diff --git a/<file> b/<file>` header per file. */
  diff: string;
}

const done = (stdout: string): GitResult => ({ code: 0, stdout, stderr: '' });
const fatal = (message: string): GitResult => ({
  code: 128,
  stdout: '',
  stderr: `fatal: ${message}\n`,
});
const isFullSha = (rev: string): boolean => /^[0-9a-f]{40}$/.test(rev);

/** The first line of git's usage for `merge-base`, which git prints for a call it cannot read. */
const MERGE_BASE_USAGE = 'usage: git merge-base [-a | --all] <commit> <commit>...';

/** The files a diff changes, in the order it names them. */
const filesOf = (diff: string): string[] =>
  [...diff.matchAll(/^diff --git a\/(.+?) b\/.+$/gm)].map(([, file = '']) => file);

const VERBS = ['log', 'rev-list', 'show', 'diff-tree', 'diff', 'merge-base'];

export const commitGraphGit = (graph: ReadonlyMap<string, GraphCommit>): Git => {
  /** Every commit `from` reaches, itself too. */
  const reach = (from: string): Set<string> => {
    const seen = new Set<string>();
    const todo = [from];
    for (let at = todo.pop(); at !== undefined; at = todo.pop()) {
      if (seen.has(at)) continue;
      seen.add(at);
      todo.push(...(graph.get(at)?.parents ?? []));
    }
    return seen;
  };
  /** The commit `rev` names, `<commit>^` its first parent; none when the graph does not hold it. */
  const commitOf = (rev: string): string | undefined => {
    const name = rev.replace(/\^$/, '');
    const id = name === rev ? rev : graph.get(name)?.parents[0];
    return id !== undefined && graph.has(id) ? id : undefined;
  };
  /**
   * git's refusal of the revision or range `arg`, when the graph does not hold what it names. git
   * reads a full sha as a commit's name before it looks for the commit, and any other name it cannot
   * resolve as a path, unless a `--` says where the paths start.
   */
  const refusalOf = (arg: string, pathsApart: boolean): GitResult | undefined => {
    const rev = arg.replace(/^\^/, '');
    const ends = rev.split('..');
    const missing = ends.filter((end) => commitOf(end) === undefined);
    if (missing.length === 0) return undefined;
    if (missing.every(isFullSha)) {
      return fatal(ends.length > 1 ? `Invalid revision range ${rev}` : `bad object ${rev}`);
    }
    return fatal(
      pathsApart
        ? `bad revision '${arg}'`
        : `ambiguous argument '${arg}': unknown revision or path not in the working tree.\nUse '--' to separate paths from revisions, like this:\n'git <command> [<revision>...] -- [<file>...]'`,
    );
  };

  return async (_cwd, args) => {
    const at = args.findIndex((arg) => VERBS.includes(arg));
    const verb = args[at];
    const rest = args.slice(at + 1);
    const flags = rest.filter((arg) => arg.startsWith('-') && arg !== '--');
    const stop = rest.indexOf('--');
    const revs = (stop < 0 ? rest : rest.slice(0, stop)).filter((arg) => !arg.startsWith('-'));
    const plain = (): GitResult => done(verb === 'log' ? 'f00dfee Wait\n' : 'diff --git a/x b/x\n');

    if (verb === 'merge-base') {
      const [of, head] = revs;
      if (of === undefined || head === undefined) {
        return { code: 129, stdout: '', stderr: `${MERGE_BASE_USAGE}\n` };
      }
      const missing = [of, head].find((rev) => !graph.has(rev));
      if (missing !== undefined) return fatal(`Not a valid commit name ${missing}`);
      return { code: reach(head).has(of) ? 0 : 1, stdout: '', stderr: '' };
    }

    if (verb === undefined) return plain();
    for (const rev of revs) {
      const refused = refusalOf(rev, stop >= 0);
      if (refused !== undefined) return refused;
    }

    const format =
      flags.find((each) => each.startsWith('--format='))?.slice('--format='.length) ??
      flags.find((each) => each.startsWith('--pretty=format:'))?.slice('--pretty=format:'.length) ??
      '';
    const line = (sha: string, commit: GraphCommit): string =>
      format
        .replaceAll('%H', sha)
        .replaceAll('%h', sha.slice(0, 7))
        .replaceAll('%s', commit.subject)
        .replaceAll('%P', commit.parents.join(' '))
        .replaceAll('%n', '\n');
    const withChange = (sha: string, commit: GraphCommit): string => {
      const head = format === '' ? `commit ${sha}\n\n    ${commit.subject}\n` : line(sha, commit);
      if (flags.includes('--name-only')) return `${head}\n${filesOf(commit.diff).join('\n')}\n`;
      if (flags.includes('-p') || flags.includes('--patch')) return `${head}\n${commit.diff}`;
      return `${head}\n`;
    };

    if (verb === 'diff') {
      const [from = '', to = ''] = revs;
      const [base, tip] = [commitOf(from), commitOf(to)];
      if (base === undefined || tip === undefined) return plain();
      // The commit's own change, or the change of every commit `to` reaches and `from` does not.
      const between =
        from === `${to}^` ? [tip] : [...reach(tip)].filter((sha) => !reach(base).has(sha));
      const diff = between.map((each) => graph.get(each)?.diff ?? '').join('');
      // With -z each field ends in a NUL, as git prints it.
      const z = flags.includes('-z');
      if (flags.includes('--name-only')) {
        const end = z ? '\0' : '\n';
        return done(
          filesOf(diff)
            .map((file) => `${file}${end}`)
            .join(''),
        );
      }
      if (flags.includes('--name-status'))
        return done(
          filesOf(diff)
            .map((file) => (z ? `M\0${file}\0` : `M\t${file}`))
            .join(z ? '' : '\n'),
        );
      return done(diff);
    }

    if (verb === 'show' || verb === 'diff-tree') {
      const sha = commitOf(revs[0] ?? '') ?? '';
      const commit = graph.get(sha);
      return commit === undefined ? plain() : done(withChange(sha, commit));
    }

    // `log` and `rev-list`: the commits of the range, newest first.
    const shown = revs.filter((rev) => !rev.startsWith('^'));
    const hidden = new Set(
      revs.flatMap((rev) => {
        if (rev.startsWith('^')) return [...reach(rev.slice(1))];
        const [from, to] = rev.split('..');
        return to === undefined || from === undefined ? [] : [...reach(from)];
      }),
    );
    const tips = shown.map((rev) => rev.split('..').at(-1) ?? rev);
    const listed: string[] = [];
    if (flags.includes('--first-parent')) {
      for (let sha: string | undefined = tips[0]; sha !== undefined && !hidden.has(sha); ) {
        listed.push(sha);
        sha = graph.get(sha)?.parents[0];
      }
    } else {
      const inRange = new Set(
        tips.flatMap((tip) => [...reach(tip)]).filter((sha) => !hidden.has(sha)),
      );
      // Children before their parents, as git lists them.
      listed.push(...[...inRange].sort((a, b) => (reach(a).has(b) ? -1 : reach(b).has(a) ? 1 : 0)));
    }
    const kept = listed
      .filter((sha) => !flags.includes('--no-merges') || (graph.get(sha)?.parents.length ?? 0) < 2)
      .map((sha): [string, GraphCommit] => [
        sha,
        graph.get(sha) ?? { parents: [], subject: '', diff: '' },
      ]);
    if (flags.includes('--reverse')) kept.reverse();
    if (verb === 'rev-list') return done(kept.map(([sha]) => `${sha}\n`).join(''));
    return done(kept.map(([sha, commit]) => withChange(sha, commit)).join(''));
  };
};
