// A git that reads a small commit graph held in memory, for tests of what a plan reads of a
// repository's history without a process: `log`, `rev-list`, `show`/`diff-tree` and `diff` of
// known commits, and `merge-base --is-ancestor`. `merge-base` refuses as git does: a revision the
// graph does not hold is not a valid commit name (code 128), and fewer than two revisions its usage
// (code 129). To the other commands such a revision, and any other command, answers as a plain stub
// does: a log line and a one-file diff.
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
      if (missing !== undefined) {
        return { code: 128, stdout: '', stderr: `fatal: Not a valid commit name ${missing}\n` };
      }
      return { code: reach(head).has(of) ? 0 : 1, stdout: '', stderr: '' };
    }

    const known = (rev: string) => graph.has(rev.replace(/\^$/, ''));
    if (!revs.every((rev) => known(rev.replace(/^\^/, '').split('..').at(-1) ?? rev))) {
      return plain();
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
      if (!graph.has(to)) return plain();
      // The commit's own change, or the change of every commit `to` reaches and `from` does not.
      const between =
        from === `${to}^` ? [to] : [...reach(to)].filter((sha) => !reach(from).has(sha));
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
      const [sha = ''] = revs;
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
