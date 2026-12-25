// A fake clone that holds a small commit graph and answers the commands a count of an attempt's
// commits may ask of it, as git does: `rev-list` (ranges, `^exclusions`, `--count`, `--parents`,
// `--first-parent`, `--exclude-first-parent-only`, `--merges`, `--no-merges`, `--reverse`, `-n`, `--stdin`), `merge-base` (also
// `--is-ancestor`), `rev-parse`, `diff-tree` (a merge's combined diff shows only a resolution of
// its own: nothing for a merge that took each side as it was) and `cat-file -p`. A revision it does
// not hold fails with code 128: in git's words for `merge-base` and for the forms of `rev-list` the
// commit count sends, as a bad revision otherwise. Any other command is an error, so code that asks
// something else fails loudly.

import type { Git, GitOptions, GitResult } from '../../src/workspace/git.ts';

/** A commit of the graph: its parents, first parent first, and whether a merge resolved anything. */
export interface GraphCommit {
  parents: readonly string[];
  /** A merge whose combined diff (`diff-tree --cc`) is not empty: it holds a resolution of its own. */
  resolved?: boolean;
}

export type Graph = Readonly<Record<string, GraphCommit>>;

export interface GraphCall {
  cwd: string;
  args: readonly string[];
  options: GitOptions | undefined;
}

const ok = (stdout: string): GitResult => ({ code: 0, stdout, stderr: '' });
const fatal = (message: string): GitResult => ({
  code: 128,
  stdout: '',
  stderr: `fatal: ${message}\n`,
});
const bad = (rev: string): GitResult => fatal(`bad revision '${rev}'`);
const isFullSha = (rev: string): boolean => /^[0-9a-f]{40}$/.test(rev);

/**
 * A git over `graph`, where `refs` names the commit each ref points at (the attempt's branch as
 * `refs/heads/<branch>`). A command named in `failing` answers `fatal: bad object` with code 128.
 */
export const graphGit = (
  graph: Graph,
  refs: Readonly<Record<string, string>>,
  failing: readonly string[] = [],
) => {
  const calls: GraphCall[] = [];
  const parentsOf = (id: string): readonly string[] => graph[id]?.parents ?? [];

  /** The commit a revision names: a ref, a commit, `^{commit}` of either, or its `^N` parent. */
  const resolve = (rev: string): string | undefined => {
    const plain = rev.replace(/\^\{commit\}$/, '');
    const [, name = '', parent] = /^(.+?)(?:\^(\d*))?$/.exec(plain) ?? [];
    const id = refs[name] ?? name;
    if (graph[id] === undefined) return undefined;
    if (parent === undefined) return id;
    return parentsOf(id)[Number(parent === '' ? 1 : parent) - 1];
  };
  const ancestors = (from: readonly string[], firstParentOnly = false): Set<string> => {
    const found = new Set<string>();
    const todo = [...from];
    for (let next = todo.pop(); next !== undefined; next = todo.pop()) {
      if (found.has(next)) continue;
      found.add(next);
      todo.push(...(firstParentOnly ? parentsOf(next).slice(0, 1) : parentsOf(next)));
    }
    return found;
  };

  /**
   * git's refusal of `rev`, which `arg` names, as rev-list words it for a range from a commit, a
   * range to a ref, and a full sha outside a range.
   */
  const unknown = (arg: string, rev: string, lower: boolean, piped: boolean): GitResult => {
    if (arg.includes('..')) {
      if (lower) return fatal(`Invalid revision range ${arg}`);
      return piped
        ? bad(arg)
        : fatal(`ambiguous argument '${arg}': unknown revision or path not in the working tree.`);
    }
    return isFullSha(rev) ? fatal(`bad object ${rev}`) : bad(rev);
  };

  const revList = (args: readonly string[], stdin: string | undefined): GitResult => {
    const heads: string[] = [];
    const hidden: string[] = [];
    let limit: number | undefined;
    // `--stdin` reads the revisions after the arguments', one per line.
    const piped = args.includes('--stdin')
      ? (stdin ?? '').split('\n').filter((rev) => rev !== '')
      : [];
    const rest = [...args.slice(1), ...piped];
    const fromStdin = (at: number): boolean => at >= args.length - 1;
    for (let at = 0; at < rest.length; at++) {
      const arg = rest[at] ?? '';
      if (arg === '--') break;
      if (arg === '-n' || arg === '--max-count') {
        limit = Number(rest[++at]);
        continue;
      }
      if (/^--max-count=\d+$/.test(arg)) limit = Number(arg.slice(arg.indexOf('=') + 1));
      else if (/^-\d+$/.test(arg)) limit = Number(arg.slice(1));
      if (arg.startsWith('-')) continue;
      // `from..to` hides what `from` reaches and lists up to `to`; `^rev` only hides.
      const [lower, upper] = arg.includes('..')
        ? (arg.split('..') as [string, string])
        : arg.startsWith('^')
          ? ([arg.slice(1), undefined] as const)
          : ([undefined, arg] as const);
      for (const [rev, into] of [
        [lower, hidden],
        [upper, heads],
      ] as const) {
        if (rev === undefined || rev === '') continue;
        const id = resolve(rev);
        if (id === undefined) return unknown(arg, rev, into === hidden, fromStdin(at));
        into.push(id);
      }
    }
    const excluded = ancestors(hidden, args.includes('--exclude-first-parent-only'));
    const wanted = [...ancestors(heads, args.includes('--first-parent'))].filter(
      (id) => !excluded.has(id),
    );
    // Newest first: a commit comes before its parents.
    const inRange = new Set(wanted);
    const listed: string[] = [];
    // How many listed commits have each as a parent, counted once for each commit that has it.
    const pending = new Map(wanted.map((id) => [id, 0]));
    for (const id of wanted) {
      for (const parent of new Set(parentsOf(id))) {
        if (pending.has(parent)) pending.set(parent, (pending.get(parent) ?? 0) + 1);
      }
    }
    const ready = wanted.filter((id) => pending.get(id) === 0);
    for (let next = ready.shift(); next !== undefined; next = ready.shift()) {
      listed.push(next);
      for (const parent of parentsOf(next)) {
        if (!inRange.has(parent)) continue;
        const left = (pending.get(parent) ?? 0) - 1;
        pending.set(parent, left);
        if (left === 0) ready.push(parent);
      }
    }
    let lines = listed.filter((id) => {
      if (args.includes('--merges')) return parentsOf(id).length > 1;
      if (args.includes('--no-merges')) return parentsOf(id).length <= 1;
      return true;
    });
    if (args.includes('--reverse')) lines.reverse();
    if (limit !== undefined) lines = lines.slice(0, limit);
    if (args.includes('--count')) return ok(`${lines.length}\n`);
    const shown = lines.map((id) =>
      args.includes('--parents') ? [id, ...parentsOf(id)].join(' ') : id,
    );
    return ok(shown.map((line) => `${line}\n`).join(''));
  };

  const mergeBase = (args: readonly string[]): GitResult => {
    const [one = '', other = ''] = args.slice(1).filter((arg) => !arg.startsWith('-'));
    const first = resolve(one);
    const second = resolve(other);
    // git names a full sha no valid commit name, and any other revision no valid object name.
    const refused = (rev: string): GitResult =>
      fatal(`Not a valid ${isFullSha(rev) ? 'commit' : 'object'} name ${rev}`);
    if (first === undefined) return refused(one);
    if (second === undefined) return refused(other);
    if (args.includes('--is-ancestor')) {
      return { code: ancestors([second]).has(first) ? 0 : 1, stdout: '', stderr: '' };
    }
    const common = [...ancestors([first])].filter((id) => ancestors([second]).has(id));
    const best = common.find((id) =>
      common.every((each) => each === id || !ancestors([each]).has(id)),
    );
    return best === undefined ? { code: 1, stdout: '', stderr: '' } : ok(`${best}\n`);
  };

  const diffTree = (args: readonly string[]): GitResult => {
    const rev =
      args
        .slice(1)
        .filter((arg) => !arg.startsWith('-'))
        .at(-1) ?? '';
    const id = resolve(rev);
    if (id === undefined) return bad(rev);
    const commit = graph[id];
    // A merge's plain diff-tree shows nothing; its combined diff only what the merge resolved.
    if (parentsOf(id).length > 1) {
      const combined = args.includes('--cc') || args.includes('-c');
      if (!combined || commit?.resolved !== true) return ok('');
      return ok(
        `${id}\ndiff --cc src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@@ -1 -1 +1 @@@\n++resolved\n`,
      );
    }
    return ok(
      `${id}\ndiff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n+changed\n`,
    );
  };

  const git: Git = (cwd, args, options) => {
    calls.push({ cwd, args, options });
    const [command = ''] = args;
    if (failing.includes(command)) {
      return Promise.resolve({ code: 128, stdout: '', stderr: 'fatal: bad object\n' });
    }
    switch (command) {
      case 'rev-list':
        return Promise.resolve(revList(args, options?.stdin));
      case 'merge-base':
        return Promise.resolve(mergeBase(args));
      case 'diff-tree':
        return Promise.resolve(diffTree(args));
      case 'rev-parse': {
        const rev =
          args
            .slice(1)
            .filter((arg) => !arg.startsWith('-'))
            .at(-1) ?? '';
        const id = resolve(rev);
        return Promise.resolve(id === undefined ? bad(rev) : ok(`${id}\n`));
      }
      case 'cat-file': {
        const rev = args.at(-1) ?? '';
        const id = resolve(rev);
        if (id === undefined) return Promise.resolve(bad(rev));
        const parents = parentsOf(id).map((parent) => `parent ${parent}\n`);
        return Promise.resolve(ok(`tree ${'0'.repeat(40)}\n${parents.join('')}\nA commit\n`));
      }
      default:
        return Promise.resolve({
          code: 128,
          stdout: '',
          stderr: `fatal: the fake graph does not answer ${args.join(' ')}\n`,
        });
    }
  };
  return { git, calls };
};
