// The reader of a repository's recipes, brewers and lenses, on a fake git over commits held in
// memory and once on git's recorded answers: from git's objects at a commit, never a worktree, with
// links, submodules and files past the size limit refused by name, and a commit read once.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { devNull } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { ProjectFiles } from '../../src/engine/project-files.ts';
import { MAX_INPUT_BYTES } from '../../src/engine/recipe-files.ts';
import type { GitOptions, GitResult } from '../../src/workspace/git.ts';
import { projectFilesReader } from '../../src/workspace/project-files-git.ts';
import { fakeGit, suiteFolders } from '../helpers/attempt-worktrees.ts';
import { gitOnRecording } from '../helpers/recorded-worktree-git.ts';

/** A file of a commit: its mode, its text, and the size git lists when that is not its text's. */
interface Entry {
  mode?: '100644' | '100755' | '120000' | '160000';
  text?: string;
  size?: number;
}
type Commits = Record<string, Record<string, Entry>>;

const START = 'a'.repeat(40);
const LATER = 'b'.repeat(40);
/** What a runner lets one call print when the call sets no limit. */
const DEFAULT_OUTPUT_BYTES = 4 * 1024 * 1024;

const parentOf = (path: string): string => path.split('/').slice(0, -1).join('/');

/**
 * The repository's fake git over `commits`, which answers `ls-tree`, `cat-file` and `rev-parse` as
 * git does, `HEAD` being the last commit, and stops a call that prints past its limit. An object id
 * follows from the file's text, as git's does, so two repositories share an id only for one text.
 */
const repository = (commits: Commits) => {
  const ids = new Map<string, string>();
  const objects = new Map<string, string>();
  for (const [commit, files] of Object.entries(commits)) {
    for (const [path, { text = '' }] of Object.entries(files)) {
      const id = createHash('sha1').update(text).digest('hex');
      ids.set(`${commit}:${path}`, id);
      objects.set(id, text);
    }
  }
  const named = (ref: string): string => {
    const commit = ref.replace(/\^\{commit\}$/, '');
    return commit === 'HEAD' ? (Object.keys(commits).at(-1) ?? '') : commit;
  };
  const lsTree = (args: readonly string[]): GitResult => {
    const flags = args.filter((arg) => arg.startsWith('-') && arg !== '--');
    const [ref = '', ...specs] = args.filter((arg) => !arg.startsWith('-'));
    const commit = named(ref);
    const files = commits[commit];
    if (files === undefined) {
      return { code: 128, stdout: '', stderr: `fatal: Not a valid object name ${ref}\n` };
    }
    const folders = new Set<string>();
    for (const path of Object.keys(files)) {
      for (let at = parentOf(path); at !== ''; at = parentOf(at)) folders.add(at);
    }
    const all = [...Object.keys(files), ...folders].sort();
    const under = (folder: string) => all.filter((path) => parentOf(path) === folder);
    const listed = flags.includes('-r')
      ? Object.keys(files)
          .sort()
          .filter(
            (path) =>
              specs.length === 0 ||
              specs.some((spec) => {
                const bare = spec.replace(/\/$/, '');
                return path === bare || path.startsWith(`${bare}/`);
              }),
          )
      : specs.length === 0
        ? under('')
        : specs.flatMap((spec) =>
            spec.endsWith('/') ? under(spec.slice(0, -1)) : all.filter((path) => path === spec),
          );
    const long = flags.includes('-l') || flags.includes('--long');
    const lines = [...new Set(listed)].map((path) => {
      const entry = files[path];
      const mode = entry === undefined ? '040000' : (entry.mode ?? '100644');
      const type = entry === undefined ? 'tree' : mode === '160000' ? 'commit' : 'blob';
      const size =
        type === 'blob' ? String(entry?.size ?? Buffer.byteLength(entry?.text ?? '')) : '-';
      const id = ids.get(`${commit}:${path}`) ?? 'f'.repeat(40);
      return `${mode} ${type} ${id}${long ? ` ${size.padStart(7)}` : ''}\t${path}`;
    });
    const end = flags.includes('-z') ? '\0' : '\n';
    return { code: 0, stdout: lines.map((line) => `${line}${end}`).join(''), stderr: '' };
  };
  const catFile = (args: readonly string[], stdin: string): GitResult => {
    if (args.includes('--batch')) {
      const printed = stdin
        .split('\n')
        .filter((id) => id !== '')
        .map((id) => {
          const text = objects.get(id);
          if (text === undefined) return `${id} missing\n`;
          // A text that holds U+FFFD stands for one byte that is not UTF-8.
          const bytes = Buffer.byteLength(text.replaceAll('�', '?'));
          return `${id} blob ${bytes}\n${text}\n`;
        });
      return { code: 0, stdout: printed.join(''), stderr: '' };
    }
    const text = objects.get(args.at(-1) ?? '');
    return text === undefined
      ? { code: 128, stdout: '', stderr: 'fatal: bad object\n' }
      : { code: 0, stdout: text, stderr: '' };
  };
  const answer = (args: readonly string[], options: GitOptions = {}): GitResult => {
    const at = args.findIndex((arg) => ['ls-tree', 'cat-file', 'rev-parse'].includes(arg));
    const rest = args.slice(at + 1);
    const result =
      args[at] === 'ls-tree'
        ? lsTree(rest)
        : args[at] === 'cat-file'
          ? catFile(rest, options.stdin ?? '')
          : args[at] === 'rev-parse'
            ? { code: 0, stdout: `${named(args.at(-1) ?? '')}\n`, stderr: '' }
            : { code: 128, stdout: '', stderr: `fatal: the fake has no answer\n` };
    return Buffer.byteLength(result.stdout) > (options.maxOutputBytes ?? DEFAULT_OUTPUT_BYTES)
      ? { code: null, stdout: '', stderr: 'git printed too much', killed: 'too-much-output' }
      : result;
  };
  const fake = fakeGit((_cwd, args) => answer(args, fake.options.at(-1)));
  /** Whether any call asked git for the object of `path` at `commit`. */
  const wasRead = (commit: string, path: string): boolean => {
    const id = ids.get(`${commit}:${path}`);
    assert.ok(id !== undefined, `the fake has no ${path}`);
    return fake.calls.some(
      (call, i) => call.includes(id) || fake.options[i]?.stdin?.includes(id) === true,
    );
  };
  return { ...fake, wasRead };
};

const byPath = <File extends { path: string }>(files: readonly File[]): File[] =>
  [...files].sort((a, b) => a.path.localeCompare(b.path));
/** Each kind's files in order of their paths. */
const sorted = ({ recipes, brewers, lenses }: ProjectFiles) => ({
  recipes: byPath(recipes),
  brewers: byPath(brewers),
  lenses: byPath(lenses),
});
const none = { recipes: [], brewers: [], lenses: [] };

const LENS = '.foedrum/lenses/diff/security.md';
/** A commit's one sound lens, and what the reader gives for it. */
const soundLens = { [LENS]: { text: 'Mind the doors.\n' } };
const readLens = { path: LENS, text: 'Mind the doors.\n' };

describe('projectFilesReader', () => {
  const folder = suiteFolders('project-files');

  it("reads a project's files at the commit the change starts at", async () => {
    const at = (when: string) => ({
      '.foedrum/recipes/pale.jsonc': { text: `// pale ${when}\n{}\n` },
      '.foedrum/brewers/brewmaster.md': { mode: '100755' as const, text: `brew ${when}\n` },
      [LENS]: { text: `doors ${when}\n` },
      '.foedrum/lenses/plan/scope.md': { text: `scope ${when} – ünï\n` },
    });
    const { git } = repository({ [START]: at('at the start'), [LATER]: at('later') });
    const files = await projectFilesReader(git)('/work/clone', START);
    assert.deepEqual(sorted(files), {
      recipes: [{ path: '.foedrum/recipes/pale.jsonc', text: '// pale at the start\n{}\n' }],
      brewers: [{ path: '.foedrum/brewers/brewmaster.md', text: 'brew at the start\n' }],
      lenses: [
        { path: LENS, text: 'doors at the start\n' },
        { path: '.foedrum/lenses/plan/scope.md', text: 'scope at the start – ünï\n' },
      ],
    });
  });

  it("reads git's recorded answers, refusing a link, a submodule and a large file", async () => {
    const recorded = gitOnRecording('project-files/project-files', folder());
    const { head = '' } = recorded.commits;
    const read = projectFilesReader(recorded.git);
    const { recipes, brewers, lenses } = sorted(await read(recorded.path('/work/clone'), head));
    const all = [...recipes, ...brewers, ...lenses];
    assert.deepEqual(
      all.filter((file) => 'text' in file),
      [
        { path: '.foedrum/recipes/pale.jsonc', text: '{}\n' },
        { path: '.foedrum/brewers/brewmaster.md', text: 'Brew.\n' },
        readLens,
      ],
    );
    const refused = all.filter((file) => 'unreadable' in file);
    assert.deepEqual(
      refused.map((file) => file.path),
      ['.foedrum/recipes/vendor', '.foedrum/brewers/big.md', '.foedrum/lenses/diff/link.md'],
    );
    const [submodule, big, link] = refused.map((file) => file.unreadable);
    assert.match(submodule ?? '', /submodule/);
    assert.match(big ?? '', new RegExp(String(MAX_INPUT_BYTES)));
    assert.match(link ?? '', /link/);
    assert.deepEqual(recorded.unanswered(), []);
  });

  it("reads git's objects, never a file of a worktree changed since the commit", async () => {
    const clone = folder();
    mkdirSync(join(clone, '.foedrum', 'lenses', 'diff'), { recursive: true });
    writeFileSync(join(clone, LENS), 'Leave the doors open.\n');
    writeFileSync(join(clone, '.foedrum', 'lenses', 'diff', 'new.md'), 'Not committed.\n');
    const { git } = repository({ [START]: soundLens });
    const files = await projectFilesReader(git)(clone, START);
    assert.deepEqual(files, { ...none, lenses: [readLens] });
  });

  it("lists only the files the Brewery's folders would list", async () => {
    const other = { text: 'Not one of the files.\n' };
    const { git } = repository({
      [START]: {
        '.foedrum/recipes/notes.txt': other,
        '.foedrum/recipes/pale.jsonc.orig': other,
        '.foedrum/brewers/taster.md.bak': other,
        '.foedrum/lenses/diff/security.md.bak': other,
        '.foedrum/recipes/old/deep.jsonc': other,
        '.foedrum/recipes-old/pale.jsonc': other,
        '.foedrum/brewers/taster.jsonc': other,
        '.foedrum/lenses/other/security.md': other,
        '.foedrum/lenses/diff/deeper/security.md': other,
        '.foedrum/house-yeast/waits.md': other,
        '.foedrum/test-map.jsonc': other,
        'recipes/pale.jsonc': other,
        // Directly in lenses/: listed, so the load refuses it for its place.
        '.foedrum/lenses/stray.md': { text: 'A stray.\n' },
      },
    });
    const files = await projectFilesReader(git)('/work/clone', START);
    assert.deepEqual(files, {
      ...none,
      lenses: [{ path: '.foedrum/lenses/stray.md', text: 'A stray.\n' }],
    });
  });

  it('gives no files for a commit with none', async () => {
    const { git } = repository({ [START]: { 'src/app.ts': { text: 'export {};\n' } } });
    assert.deepEqual(await projectFilesReader(git)('/work/clone', START), none);
  });

  it('refuses a link, naming it, and never reads what it holds', async () => {
    const link = '.foedrum/lenses/diff/link.md';
    const fake = repository({
      [START]: { ...soundLens, [link]: { mode: '120000', text: '../../../secrets' } },
    });
    const { lenses } = await projectFilesReader(fake.git)('/work/clone', START);
    const [refused, sound] = byPath(lenses);
    assert.equal(refused?.path, link);
    assert.ok(refused !== undefined && 'unreadable' in refused);
    assert.match(refused.unreadable, /link/);
    assert.deepEqual(sound, readLens);
    assert.equal(fake.wasRead(START, link), false);
  });

  it('refuses a submodule, naming it', async () => {
    const { git } = repository({
      [START]: { ...soundLens, '.foedrum/recipes/vendor': { mode: '160000' } },
    });
    const files = await projectFilesReader(git)('/work/clone', START);
    const [refused] = files.recipes;
    assert.equal(files.recipes.length, 1);
    assert.equal(refused?.path, '.foedrum/recipes/vendor');
    assert.ok(refused !== undefined && 'unreadable' in refused);
    assert.match(refused.unreadable, /submodule/);
    assert.deepEqual(files.lenses, [readLens]);
  });

  it('refuses a file git lists as larger than MAX_INPUT_BYTES, naming it, unread', async () => {
    const big = '.foedrum/brewers/big.md';
    // Its text is short: only the size git lists says it is too large.
    const fake = repository({
      [START]: { ...soundLens, [big]: { text: 'Short.\n', size: MAX_INPUT_BYTES + 1 } },
    });
    const files = await projectFilesReader(fake.git)('/work/clone', START);
    const [refused] = files.brewers;
    assert.equal(refused?.path, big);
    assert.ok(refused !== undefined && 'unreadable' in refused);
    assert.match(refused.unreadable, new RegExp(String(MAX_INPUT_BYTES)));
    assert.deepEqual(files.lenses, [readLens]);
    assert.equal(fake.wasRead(START, big), false);
  });

  it('reads a file of exactly MAX_INPUT_BYTES', async () => {
    const text = 'a'.repeat(MAX_INPUT_BYTES);
    const { git } = repository({ [START]: { [LENS]: { text } } });
    const { lenses } = await projectFilesReader(git)('/work/clone', START);
    const [read] = lenses;
    assert.ok(read !== undefined && 'text' in read);
    assert.equal(read.text.length, MAX_INPUT_BYTES);
  });

  it('reads files that together are more than one git call prints', async () => {
    const names = ['a', 'b', 'c', 'd', 'e'];
    const files = Object.fromEntries(
      names.map((name) => [
        `.foedrum/lenses/diff/${name}.md`,
        { text: name.repeat(MAX_INPUT_BYTES) },
      ]),
    );
    const { git } = repository({ [START]: files });
    const { lenses } = await projectFilesReader(git)('/work/clone', START);
    assert.deepEqual(
      byPath(lenses).map((file) => ('text' in file ? [file.text[0], file.text.length] : file)),
      names.map((name) => [name, MAX_INPUT_BYTES]),
    );
  });

  it('refuses a file that is not UTF-8 text, naming it', async () => {
    const { git } = repository({ [START]: { [LENS]: { text: 'Caf�\n' } } });
    const { lenses } = await projectFilesReader(git)('/work/clone', START);
    const [refused] = lenses;
    assert.equal(lenses.length, 1);
    assert.equal(refused?.path, LENS);
    assert.ok(refused !== undefined && 'unreadable' in refused);
    assert.match(refused.unreadable, /UTF-8/);
  });

  it('reads in halves a part git stops for printing too much', async () => {
    // A byte that is no UTF-8 becomes three as git's output is decoded, past what was planned.
    const noText = (last: string) => ({
      text: `${'�'.repeat(MAX_INPUT_BYTES - 1)}${last}`,
      size: MAX_INPUT_BYTES,
    });
    const paths = ['.foedrum/lenses/diff/a.md', '.foedrum/lenses/diff/b.md'];
    const { git, calls } = repository({
      [START]: { [paths[0] ?? '']: noText('�'), [paths[1] ?? '']: noText('b') },
    });
    const { lenses } = await projectFilesReader(git)('/work/clone', START);
    assert.deepEqual(
      byPath(lenses),
      paths.map((path) => ({ path, unreadable: 'it is not UTF-8 text' })),
    );
    assert.equal(calls.filter((call) => call.includes('--batch')).length, 3);
  });

  it("runs git in the clone with no hook or fsmonitor of the clone's", async () => {
    const { git, options } = repository({ [START]: soundLens });
    await projectFilesReader(git)('/work/clone', START);
    const inClone = { 'core.hooksPath': devNull, 'core.fsmonitor': 'false' };
    assert.deepEqual(
      options.map((given) => given?.config),
      [inClone, inClone],
    );
  });

  it("runs every git call under the caller's abort signal", async () => {
    const { signal } = new AbortController();
    const { git, options } = repository({ [START]: soundLens });
    await projectFilesReader(git)('/work/clone', START, signal);
    assert.deepEqual(
      options.map((given) => given?.signal === signal),
      [true, true],
    );
  });

  it('reads a commit it has read from git no more', async () => {
    const { git, calls } = repository({ [START]: soundLens });
    const read = projectFilesReader(git);
    const first = await read('/work/clone', START);
    const asked = calls.length;
    const second = await read('/work/clone', START);
    assert.deepEqual(first, { ...none, lenses: [readLens] });
    assert.deepEqual(second, first);
    assert.equal(calls.length, asked);
  });

  it('reads another commit of a repository it has read', async () => {
    const { git } = repository({
      [START]: soundLens,
      [LATER]: { [LENS]: { text: 'Mind the windows.\n' } },
    });
    const read = projectFilesReader(git);
    await read('/work/clone', START);
    const files = await read('/work/clone', LATER);
    assert.deepEqual(files.lenses, [{ path: LENS, text: 'Mind the windows.\n' }]);
  });

  it('reads a commit again for another clone that has the same commit', async () => {
    const clones = new Map([
      ['/work/app', repository({ [START]: soundLens })],
      ['/work/site', repository({ [START]: { [LENS]: { text: 'Mind the windows.\n' } } })],
    ]);
    const read = projectFilesReader(async (cwd, args, options) => {
      const clone = clones.get(cwd);
      assert.ok(clone !== undefined, `no clone at ${cwd}`);
      return clone.git(cwd, args, options);
    });
    assert.deepEqual((await read('/work/app', START)).lenses, [readLens]);
    assert.deepEqual((await read('/work/site', START)).lenses, [
      { path: LENS, text: 'Mind the windows.\n' },
    ]);
  });

  it("fails with git's reason, and reads the commit again the next time", async () => {
    for (const verb of ['ls-tree', 'cat-file']) {
      const fake = repository({ [START]: soundLens });
      let failing = true;
      const read = projectFilesReader(async (cwd, args, options) =>
        failing && args.includes(verb)
          ? { code: 128, stdout: '', stderr: 'fatal: the object store is gone\n' }
          : fake.git(cwd, args, options),
      );
      await assert.rejects(read('/work/clone', START), /the object store is gone/, verb);
      failing = false;
      assert.deepEqual(await read('/work/clone', START), { ...none, lenses: [readLens] }, verb);
    }
  });

  it('refuses a commit that is no full sha before git runs', async () => {
    const { git, calls } = repository({ [START]: soundLens });
    const read = projectFilesReader(git);
    for (const commit of ['HEAD', '--output=/work/out', START.slice(0, 12)]) {
      await assert.rejects(read('/work/clone', commit), /is no full commit sha/, commit);
    }
    assert.deepEqual(calls, []);
  });
});
