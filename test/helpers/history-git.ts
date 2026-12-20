// A fake git over a short history of commits, so that a read of the wrong commits, or a listing
// that follows renames, gets a different answer. It answers name listings, trees and revisions;
// what else a test's code asks goes to the test.

import type { Git, GitResult } from '../../src/workspace/git.ts';

/** What a commit did to a file: wrote the path, deleted it, or moved it with what it held. */
export type FileChange = string | readonly ['D', string] | readonly ['R', string, string];

/** A commit's files, each with what it holds. */
type Files = ReadonlyMap<string, string>;

export interface History {
  /** Each commit's files, by its sha. */
  commits: ReadonlyMap<string, Files>;
  /** The commit each branch is at, by the branch's name. */
  branches: Readonly<Record<string, string>>;
}

/** A commit: its sha, the commit before it, and what it changed. */
export type Commit = readonly [sha: string, parent: string, changes: readonly FileChange[]];

const committed = (files: Files, sha: string, changes: readonly FileChange[]): Files => {
  const next = new Map(files);
  const held = (path: string): string => {
    const found = next.get(path);
    if (found === undefined) throw new Error(`the history holds no ${path} before ${sha}`);
    next.delete(path);
    return found;
  };
  for (const change of changes) {
    if (typeof change === 'string') next.set(change, `${change} at ${sha}`);
    else if (change[0] === 'D') held(change[1]);
    else next.set(change[2], held(change[1]));
  }
  return next;
};

/** The history from `base`, a commit holding `files`, through `commits`, each after its parent. */
export const historyOf = (
  base: string,
  files: readonly string[],
  commits: readonly Commit[],
  branches: Readonly<Record<string, string>> = {},
): History => {
  const all = new Map<string, Files>([[base, new Map(files.map((path) => [path, path]))]]);
  for (const [sha, parent, changes] of commits) {
    const before = all.get(parent);
    if (before === undefined) throw new Error(`the history holds no commit ${parent}`);
    all.set(sha, committed(before, sha, changes));
  }
  return { commits: all, branches };
};

const ok = (stdout: string): GitResult => ({ code: 0, stdout, stderr: '' });
const fatal = (why: string): GitResult => ({ code: 128, stdout: '', stderr: `fatal: ${why}\n` });

const shaOf = (history: History, revision: string): string => {
  const name = revision.replace(/\^\{\w+\}$/, '').replace(/^refs\/heads\//, '');
  return history.branches[name] ?? name;
};

/** Which paths the pathspecs `specs` name; undefined for a spec with magic or a wildcard. */
const namedBy = (specs: readonly string[]): ((path: string) => boolean) | undefined => {
  const plain = specs.map((spec) => spec.replace(/^:\((?:literal|top)\)/, '').replace(/\/$/, ''));
  if (plain.some((spec) => spec.startsWith(':') || /[*?[]/.test(spec))) return undefined;
  return (path) =>
    plain.length === 0 ||
    plain.some((spec) => spec === '.' || path === spec || path.startsWith(`${spec}/`));
};

interface Entry {
  status: 'A' | 'M' | 'D' | 'R100';
  path: string;
  from?: string;
}

const entriesOf = (before: Files, after: Files, renames: boolean): Entry[] => {
  const paths = [...new Set([...before.keys(), ...after.keys()])].sort();
  const entries = paths.flatMap((path): Entry[] => {
    const [was, is] = [before.get(path), after.get(path)];
    if (was === is) return [];
    return [{ status: was === undefined ? 'A' : is === undefined ? 'D' : 'M', path }];
  });
  if (!renames) return entries;
  const gone = new Map(
    entries.flatMap(({ status, path }) =>
      status === 'D' ? [[before.get(path), path] as const] : [],
    ),
  );
  const moved = new Set<string>();
  const found = entries.map((entry): Entry => {
    const from = entry.status === 'A' ? gone.get(after.get(entry.path)) : undefined;
    if (from === undefined) return entry;
    moved.add(from);
    return { status: 'R100', path: entry.path, from };
  });
  return found.filter((entry) => entry.status !== 'D' || !moved.has(entry.path));
};

/** The answer to `args`, or undefined for what this git leaves to the test. */
const answer = (history: History, args: readonly string[]): GitResult | undefined => {
  let at = 0;
  while (args[at] === '-c') at += 2;
  const command = args[at];
  const rest = args.slice(at + 1);
  const dashes = rest.indexOf('--');
  const before = dashes === -1 ? rest : rest.slice(0, dashes);
  const options = before.filter((arg) => arg.startsWith('-'));
  const words = before.filter((arg) => !arg.startsWith('-'));
  const specs = dashes === -1 ? [] : rest.slice(dashes + 1);
  const separator = options.includes('-z') ? '\0' : '\n';
  const listed = (values: readonly string[]) =>
    ok(values.map((value) => `${value}${separator}`).join(''));
  const filesAt = (revision: string) => history.commits.get(shaOf(history, revision));

  if (command === 'rev-parse') {
    const found = words.map((word) => shaOf(history, word));
    if (found.some((sha) => !history.commits.has(sha))) return fatal('bad revision');
    return ok(found.map((sha) => `${sha}\n`).join(''));
  }
  if (command === 'cat-file') {
    const named = words.find((word) => word.includes(':'));
    if (named === undefined) return undefined;
    const [revision = '', ...path] = named.split(':');
    const held = filesAt(revision)?.get(path.join(':'));
    return held === undefined ? fatal(`no ${named}`) : ok(options.includes('-e') ? '' : held);
  }
  if (command === 'ls-tree') {
    const [tree = '', ...paths] = words;
    const [revision = '', folder] = tree.split(':');
    const files = filesAt(revision);
    const wanted = namedBy([...(folder === undefined ? [] : [folder]), ...paths, ...specs]);
    if (files === undefined || wanted === undefined) return fatal(`cannot list ${tree}`);
    const held = [...files.keys()].filter(wanted).sort();
    return listed(
      options.includes('--name-only')
        ? held
        : held.map((path) => `100644 blob ${'e'.repeat(40)}\t${path}`),
    );
  }
  const names = options.includes('--name-only') || options.includes('--name-status');
  // A patch is the test's to write.
  if (command !== 'diff' || !names) return undefined;
  const revisions = words.flatMap((word) => word.split(/\.{2,3}/));
  const [from, to] = revisions.map(filesAt);
  const wanted = namedBy(specs);
  if (revisions.length !== 2 || from === undefined || to === undefined) {
    return fatal(`bad revision ${revisions.join(' ')}`);
  }
  if (wanted === undefined) return fatal('this fake reads literal pathspecs only');
  const narrowed = (files: Files) => new Map([...files].filter(([path]) => wanted(path)));
  const entries = entriesOf(narrowed(from), narrowed(to), !options.includes('--no-renames'));
  const filter = options.find((option) => option.startsWith('--diff-filter='))?.split('=')[1];
  const kept = entries.filter(({ status }) => {
    if (filter === undefined) return true;
    const letter = status.charAt(0);
    return filter === filter.toLowerCase()
      ? !filter.includes(letter.toLowerCase())
      : filter.includes(letter);
  });
  if (options.includes('--name-only')) return listed(kept.map(({ path }) => path));
  if (separator === '\0') {
    return listed(
      kept.flatMap(({ status, path, from }) => [
        status,
        ...(from === undefined ? [] : [from]),
        path,
      ]),
    );
  }
  return listed(
    kept.map(({ status, path, from }) =>
      [status, ...(from === undefined ? [] : [from]), path].join('\t'),
    ),
  );
};

const refused = (args: readonly string[]): GitResult => fatal(`no answer to git ${args.join(' ')}`);

/** `git`, but its deadline kills the first call, as on a busy machine. */
export const killedOnce = (git: Git): Git => {
  let kills = 1;
  return async (cwd, args, options) => {
    if (kills === 0) return git(cwd, args, options);
    kills -= 1;
    return { code: null, stdout: '', stderr: 'git timed out', killed: 'timed-out' };
  };
};

/** `git`, but stopped for printing too much: what it had listed by then, and no exit code. */
export const stoppedForOutput =
  (git: Git): Git =>
  async (cwd, args, options) => ({
    ...(await git(cwd, args, options)),
    code: null,
    stderr: 'git printed too much output',
    killed: 'too-much-output',
  });

/** A git over `history`, keeping each command in `asked`; `rest` answers what it does not. */
export const historyGit = (
  history: History,
  asked: string[] = [],
  rest: (args: readonly string[]) => GitResult = refused,
): Git => {
  return async (_cwd, args) => {
    asked.push(args.join(' '));
    return answer(history, args) ?? rest(args);
  };
};
