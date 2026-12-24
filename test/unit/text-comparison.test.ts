// The tasting comparison of a measuring step on the real machine: the commands it builds
// for the script of the checkout, the files of the old text it writes, the records it reads back and
// the scratch it removes. No process starts: exec and git are fakes that record the calls.

import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  nodeFiles,
  recordsFolderOf,
  type TextFiles,
  textComparisonOf,
  textMeasureOf,
} from '../../src/checks/text-comparison.ts';
import type { TextVersion } from '../../src/checks/text-measure.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import type { Git } from '../../src/workspace/git.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';
import { BRIEF, CORRECTNESS, ROUTE, run } from '../helpers/text-comparison.ts';

describe('nodeFiles', () => {
  let dir: TempDir | undefined;
  afterEach(() => dir?.remove());

  it('writes a file in folders it makes, reads it back, and lists the folders only', () => {
    dir = makeTempDir('text-files');
    nodeFiles.write(join(dir.path, 'cases', 'case-a', 'key.json'), '{"a":1}');
    writeFileSync(join(dir.path, 'cases', 'README.md'), 'a file, no case');
    assert.equal(nodeFiles.read(join(dir.path, 'cases', 'case-a', 'key.json')), '{"a":1}');
    assert.deepEqual(nodeFiles.folders(join(dir.path, 'cases')), ['case-a']);
  });

  it('lists none for a folder that is not there, and throws for a file in its place', () => {
    dir = makeTempDir('text-files');
    assert.deepEqual(nodeFiles.folders(join(dir.path, 'nowhere')), []);
    writeFileSync(join(dir.path, 'file'), 'not a folder');
    assert.throws(() => nodeFiles.folders(join(dir?.path ?? '', 'file')));
  });

  it('removes a folder with all it holds and leaves its sibling, and a file', () => {
    dir = makeTempDir('text-files');
    nodeFiles.write(join(dir.path, 'scratch', 'brewery', 'work', 'a.md'), 'a');
    nodeFiles.write(join(dir.path, 'kept', 'results.jsonl'), '{}');
    nodeFiles.write(join(dir.path, 'one.md'), 'one');
    nodeFiles.remove(join(dir.path, 'scratch'));
    nodeFiles.remove(join(dir.path, 'one.md'));
    assert.deepEqual(nodeFiles.folders(dir.path), ['kept']);
    assert.equal(nodeFiles.read(join(dir.path, 'kept', 'results.jsonl')), '{}');
    assert.throws(() => nodeFiles.read(join(dir?.path ?? '', 'one.md')), { code: 'ENOENT' });
  });

  it('removes nothing, and does not throw, for a path that is not there', () => {
    dir = makeTempDir('text-files');
    assert.doesNotThrow(() => nodeFiles.remove(join(dir?.path ?? '', 'nowhere', 'deeper')));
  });
});

const CHECKOUT = join('/foedrum', 'checkout');
const WORKTREE = join('/work', 'acme.app', 'attempts', '12-1', 'measure', '1');
const BASE = 'b'.repeat(40);
const HEAD = 'e'.repeat(40);
const SCRIPT = join(CHECKOUT, 'scripts', 'tasting-compare.ts');
const ESCAPED_TEXT = join(CHECKOUT, '.foedrum', 'tmp', 'tasting-compare', 'escaped-text');
const OLD_TEXTS = join(CHECKOUT, '.foedrum', 'tmp', 'text-measure');
const recordsOf = (folder: string) => join(ESCAPED_TEXT, folder, 'results.jsonl');
const folderOf = (args: readonly string[]) => args[args.indexOf('--folder') + 1] ?? '';
const PLAIN = /^[A-Za-z0-9_-]{1,64}$/;

/** What a script's records of a version are: the line of each run, as the script writes them. */
const linesOf = (...records: ReturnType<typeof run>[]) =>
  records.map((record) => JSON.stringify(record)).join('\n');

/** In-memory files: what was written and removed, the case folders, and the records read. */
const filesOf = (
  more: {
    read?: Record<string, string>;
    readWith?: (path: string) => string | undefined;
    folders?: string[] | ((path: string) => string[]);
  } = {},
) => {
  const written = new Map<string, string>();
  const log: string[] = [];
  const files: TextFiles = {
    folders: (path) =>
      typeof more.folders === 'function' ? more.folders(path) : (more.folders ?? []),
    read: (path) => {
      const text = more.read?.[path] ?? written.get(path) ?? more.readWith?.(path);
      if (text === undefined) {
        throw Object.assign(new Error(`no file ${path}`), { code: 'ENOENT' });
      }
      log.push(`read ${path}`);
      return text;
    },
    write: (path, text) => void written.set(path, text),
    remove: (path) => void log.push(`remove ${path}`),
  };
  const removed = () =>
    log.filter((entry) => entry.startsWith('remove ')).map((entry) => entry.slice(7));
  return { files, written, log, removed };
};

/**
 * A fake script: it records each call, and leaves in the folder it is given the records `recordsFor`
 * plays for the text it was asked to run with. Nothing starts.
 */
const scriptOf = (
  answer: { exitCode: number | null; output?: string; recordsFor?: (v: TextVersion) => string } = {
    exitCode: 0,
  },
) => {
  const calls: {
    file: string;
    args: readonly string[];
    cwd: string;
    jobObject: boolean | undefined;
    signal?: AbortSignal;
  }[] = [];
  const recorded = new Map<string, string>();
  const versionOf = (args: readonly string[]): TextVersion =>
    args[args.indexOf('--texts') + 1] === join(WORKTREE, 'defaults', 'lenses') ? 'new' : 'old';
  const exec: ExecProcess = async (file, args, options) => {
    calls.push({
      file,
      args,
      cwd: options.cwd,
      jobObject: options.jobObject,
      ...(options.signal ? { signal: options.signal } : {}),
    });
    recorded.set(folderOf(args), answer.recordsFor?.(versionOf(args)) ?? '');
    const output = answer.output ?? '';
    return { exitCode: answer.exitCode, stdout: output, stderr: '', output };
  };
  /** The records the script left in the folder a path names, when it is a results.jsonl there. */
  const readWith = (path: string) =>
    basename(path) === 'results.jsonl' && dirname(dirname(path)) === ESCAPED_TEXT
      ? recorded.get(basename(dirname(path)))
      : undefined;
  return { exec, calls, readWith, versionOf };
};

/** A git that answers each command by its first word, and keeps what it was asked. */
const gitOf = (
  answers: {
    lsTree?: string;
    diff?: string;
    head?: string;
    show?: Record<string, string>;
    fail?: string;
  } = {},
) => {
  const calls: { cwd: string; args: readonly string[] }[] = [];
  const git: Git = async (cwd, args) => {
    calls.push({ cwd, args });
    const [word = ''] = args;
    if (word === answers.fail) return { code: 1, stdout: '', stderr: `fatal: ${word} failed\n` };
    if (word === 'ls-tree') return { code: 0, stdout: answers.lsTree ?? '', stderr: '' };
    if (word === 'diff') return { code: 0, stdout: answers.diff ?? '', stderr: '' };
    if (word === 'rev-parse') return { code: 0, stdout: `${answers.head ?? HEAD}\n`, stderr: '' };
    const spec = String(args[1]);
    return { code: 0, stdout: answers.show?.[spec] ?? `text of ${spec}`, stderr: '' };
  };
  return { git, calls };
};

const signal = new AbortController().signal;

const comparisonOver = (
  more: {
    base?: string | undefined;
    batch?: string;
    exec?: ExecProcess;
    git?: Git;
    files?: TextFiles;
  } = {},
) =>
  textComparisonOf({
    exec: more.exec ?? scriptOf().exec,
    git: more.git ?? gitOf().git,
    checkout: CHECKOUT,
    worktree: WORKTREE,
    base: 'base' in more ? more.base : BASE,
    batch: more.batch ?? 'batch-12',
    files: more.files ?? filesOf().files,
    signal,
  });

describe('recordsFolderOf', () => {
  const commit = 'c'.repeat(40);

  it('names the same folder for the same batch, version and commit, as a retry asks it', () => {
    assert.equal(recordsFolderOf('12-1', 'new', commit), recordsFolderOf('12-1', 'new', commit));
    assert.equal(recordsFolderOf('12-1', 'old', BASE), recordsFolderOf('12-1', 'old', BASE));
  });

  it('names another folder when only the batch, only the version or only the commit differs', () => {
    const names = [
      recordsFolderOf('12-1', 'new', commit),
      recordsFolderOf('12-2', 'new', commit),
      recordsFolderOf('12-1', 'old', commit),
      recordsFolderOf('12-1', 'new', 'd'.repeat(40)),
    ];
    assert.equal(new Set(names).size, names.length, names.join(' '));
  });

  it('names one plain folder, however the batch id is written', () => {
    for (const batch of ['12-1', '../../escape', 'a b/c\\d', 'x'.repeat(300), '']) {
      for (const version of ['old', 'new'] as const) {
        assert.match(recordsFolderOf(batch, version, commit), PLAIN, batch);
      }
    }
  });

  it('does not take two batches for one when their ids run into the commit', () => {
    assert.notEqual(
      recordsFolderOf('12-1a', 'new', 'a'.repeat(39)),
      recordsFolderOf('12-1', 'new', 'aa'.repeat(20)),
    );
  });
});

describe('textComparisonOf', () => {
  it("runs the checkout's script on the cases with the worktree's lenses for the new text, in a job object, and reads its records", async () => {
    const script = scriptOf({
      exitCode: 0,
      recordsFor: () =>
        linesOf(run('stale-list', 1, [ROUTE, BRIEF]), run('stale-list', 2, [ROUTE])),
    });
    const { files } = filesOf({ readWith: script.readWith });
    const runs = await comparisonOver({ exec: script.exec, files })({
      version: 'new',
      cases: ['stale-list', 'answer-refusal'],
      runs: 2,
    });
    const folder = folderOf(script.calls[0]?.args ?? []);
    assert.match(folder, PLAIN);
    assert.deepEqual(script.calls, [
      {
        file: process.execPath,
        args: [
          SCRIPT,
          '--escaped',
          '--cases',
          'stale-list,answer-refusal',
          '--runs',
          '2',
          '--texts',
          join(WORKTREE, 'defaults', 'lenses'),
          '--folder',
          folder,
          '--room',
          join(WORKTREE, 'tasting-room'),
        ],
        cwd: CHECKOUT,
        jobObject: true,
        signal,
      },
    ]);
    assert.deepEqual(
      runs.map(({ setup, run: n, attempts }) => [setup, n, attempts[0]?.findings.length]),
      [
        ['stale-list', 1, 2],
        ['stale-list', 2, 1],
      ],
    );
    assert.deepEqual(runs[0]?.attempts[0]?.usage, {
      inputTokens: 100,
      outputTokens: 20,
      cacheReadTokens: 1000,
      cacheWriteTokens: 300,
    });
  });

  it("reads the old text from the batch's start into a folder of the checkout, the lens files alone", async () => {
    const script = scriptOf();
    const { git, calls: gitCalls } = gitOf({
      lsTree: [
        'defaults/lenses/diff/correctness.md',
        'defaults/lenses/plan/sizing.md',
        'defaults/lenses/diff/notes.txt',
        'defaults/lenses/diff/sub/deep.md',
        'defaults/lenses/other/security.md',
        'defaults/lenses/diff/a b.md',
        '',
      ].join('\0'),
      show: {
        [`${BASE}:defaults/lenses/diff/correctness.md`]: 'old correctness',
        [`${BASE}:defaults/lenses/plan/sizing.md`]: 'old sizing',
      },
    });
    const { files, written } = filesOf({ readWith: script.readWith });
    await comparisonOver({ exec: script.exec, git, files })({
      version: 'old',
      cases: ['stale-list'],
      runs: 3,
    });
    const folder = folderOf(script.calls[0]?.args ?? []);
    const texts = join(OLD_TEXTS, folder);
    assert.match(folder, PLAIN);
    assert.deepEqual(
      [...written],
      [
        [join(texts, 'diff/correctness.md'), 'old correctness'],
        [join(texts, 'plan/sizing.md'), 'old sizing'],
      ],
    );
    assert.deepEqual(
      gitCalls.map(({ cwd, args }) => [cwd, ...args]),
      [
        [WORKTREE, 'ls-tree', '-r', '--name-only', '-z', BASE, '--', 'defaults/lenses'],
        [WORKTREE, 'show', `${BASE}:defaults/lenses/diff/correctness.md`],
        [WORKTREE, 'show', `${BASE}:defaults/lenses/plan/sizing.md`],
      ],
    );
    assert.equal(script.calls[0]?.args[script.calls[0].args.indexOf('--texts') + 1], texts);
    assert.equal(script.calls[0]?.jobObject, true);
  });

  it('throws what git said when it cannot list or show the old lenses', async () => {
    const call = { version: 'old', cases: ['stale-list'], runs: 3 } as const;
    await assert.rejects(
      comparisonOver({ git: gitOf({ fail: 'ls-tree' }).git })(call),
      /git ls-tree failed: fatal: ls-tree failed/,
    );
    await assert.rejects(
      comparisonOver({
        git: gitOf({ lsTree: 'defaults/lenses/diff/correctness.md', fail: 'show' }).git,
      })(call),
      /git show of defaults\/lenses\/diff\/correctness\.md failed: fatal: show failed/,
    );
  });

  it('refuses to read the old text at a start that is no commit, and runs no script', async () => {
    const { exec, calls } = scriptOf();
    const call = { version: 'old', cases: ['stale-list'], runs: 3 } as const;
    await assert.rejects(comparisonOver({ exec, base: undefined })(call), /no start commit/);
    await assert.rejects(comparisonOver({ exec, base: '--output=x' })(call), /no start commit/);
    assert.deepEqual(calls, []);
  });

  it('asks git for the worktree’s HEAD to name the new text, and not for the old text', async () => {
    const ask = async (version: TextVersion) => {
      const script = scriptOf();
      const git = gitOf();
      await comparisonOver({
        exec: script.exec,
        git: git.git,
        files: filesOf({ readWith: script.readWith }).files,
      })({ version, cases: ['stale-list'], runs: 3 });
      return git.calls.filter(({ args }) => args[0] === 'rev-parse');
    };
    assert.deepEqual(
      (await ask('new')).map(({ cwd, args }) => [cwd, ...args]),
      [[WORKTREE, 'rev-parse', 'HEAD']],
    );
    assert.deepEqual(await ask('old'), []);
  });

  it('throws what git said when it cannot read the worktree’s HEAD, and runs no script', async () => {
    const { exec, calls } = scriptOf();
    await assert.rejects(
      comparisonOver({ exec, git: gitOf({ fail: 'rev-parse' }).git })({
        version: 'new',
        cases: ['stale-list'],
        runs: 3,
      }),
      /fatal: rev-parse failed/,
    );
    assert.deepEqual(calls, []);
  });

  it('throws the end of the output of a script that failed, and when it ended with no code', async () => {
    const call = { version: 'new', cases: ['stale-list'], runs: 3 } as const;
    const long = `${'x'.repeat(600)}the end`;
    await assert.rejects(
      comparisonOver({ exec: scriptOf({ exitCode: 1, output: long }).exec })(call),
      (error: Error) =>
        error.message.startsWith('the tasting comparison of the new text ended with 1: ') &&
        error.message.endsWith('the end') &&
        error.message.length < 600,
    );
    await assert.rejects(
      comparisonOver({ exec: scriptOf({ exitCode: null }).exec })(call),
      /ended with no exit code/,
    );
  });

  it('throws when the script left no records, and when a record is not one', async () => {
    const call = { version: 'new', cases: ['stale-list'], runs: 3 } as const;
    await assert.rejects(comparisonOver()(call), /no file/);
    const script = scriptOf({
      exitCode: 0,
      recordsFor: () => '{"setup":"stale-list","run":0,"attempts":[]}',
    });
    await assert.rejects(
      comparisonOver({ exec: script.exec, files: filesOf({ readWith: script.readWith }).files })(
        call,
      ),
    );
  });

  it('returns the runs of the cases it was asked for, not those another call left in the folder', async () => {
    const script = scriptOf({
      exitCode: 0,
      recordsFor: () =>
        linesOf(
          run('answer-refusal', 1, []),
          run('stale-list', 1, [ROUTE]),
          run('answer-refusal', 2, []),
          run('stale-list', 2, [BRIEF]),
        ),
    });
    const runs = await comparisonOver({
      exec: script.exec,
      files: filesOf({ readWith: script.readWith }).files,
    })({ version: 'new', cases: ['stale-list'], runs: 2 });
    assert.deepEqual(
      runs.map(({ setup, run: n }) => [setup, n]),
      [
        ['stale-list', 1],
        ['stale-list', 2],
      ],
    );
  });
});

describe('textComparisonOf: the folder of the records', () => {
  /** The folder the script is given, for a call of `version` with these batch and commits. */
  const folderFor = async (
    version: TextVersion,
    more: { batch?: string; base?: string; head?: string } = {},
  ) => {
    const script = scriptOf();
    await comparisonOver({
      exec: script.exec,
      git: gitOf({ head: more.head ?? HEAD }).git,
      files: filesOf({ readWith: script.readWith }).files,
      ...(more.batch === undefined ? {} : { batch: more.batch }),
      ...(more.base === undefined ? {} : { base: more.base }),
    })({ version, cases: ['stale-list'], runs: 3 });
    return folderOf(script.calls[0]?.args ?? []);
  };

  it('is the same for a retry of the same batch and text, and holds the records the script left', async () => {
    for (const version of ['old', 'new'] as const) {
      assert.equal(await folderFor(version), await folderFor(version));
    }
    const script = scriptOf({
      exitCode: 0,
      recordsFor: () => linesOf(run('stale-list', 1, [ROUTE])),
    });
    const files = filesOf({ readWith: script.readWith });
    await comparisonOver({ exec: script.exec, files: files.files })({
      version: 'new',
      cases: ['stale-list'],
      runs: 1,
    });
    assert.ok(
      files.log.includes(`read ${recordsOf(folderOf(script.calls[0]?.args ?? []))}`),
      files.log.join('\n'),
    );
  });

  it('is another for another batch, for the other version, and for another text', async () => {
    // The old text is read at BASE; the new text of the last but one is at the same commit.
    const folders = [
      await folderFor('new'),
      await folderFor('new', { batch: 'batch-13' }),
      await folderFor('new', { head: 'f'.repeat(40) }),
      await folderFor('new', { head: BASE }),
      await folderFor('old'),
      await folderFor('old', { batch: 'batch-13' }),
      await folderFor('old', { base: 'a'.repeat(40) }),
    ];
    assert.equal(new Set(folders).size, folders.length, folders.join(' '));
  });

  it('keeps the old text’s folder when the worktree moves on, since only the new text changed', async () => {
    assert.equal(await folderFor('old', { head: 'f'.repeat(40) }), await folderFor('old'));
  });
});

describe('textComparisonOf: its scratch', () => {
  const scratch = (path: string) =>
    dirname(path) === ESCAPED_TEXT ? ['stale-list-1', 'stale-list-2'] : [];
  const call = (version: TextVersion) => ({ version, cases: ['stale-list'], runs: 3 }) as const;

  it('removes the scratch Breweries of the records folder once the records are read, and keeps the records', async () => {
    const script = scriptOf({
      exitCode: 0,
      recordsFor: () => linesOf(run('stale-list', 1, [ROUTE])),
    });
    const { files, removed, log } = filesOf({ readWith: script.readWith, folders: scratch });
    await comparisonOver({ exec: script.exec, files })(call('new'));
    const folder = folderOf(script.calls[0]?.args ?? []);
    assert.deepEqual(removed().sort(), [
      join(ESCAPED_TEXT, folder, 'stale-list-1'),
      join(ESCAPED_TEXT, folder, 'stale-list-2'),
    ]);
    const read = log.indexOf(`read ${recordsOf(folder)}`);
    const firstRemoval = log.findIndex((entry) => entry.startsWith('remove '));
    assert.ok(read >= 0 && read < firstRemoval, log.join('\n'));
  });

  it('removes the old text’s folder beside them, since the script has read it', async () => {
    const script = scriptOf();
    const { files, removed } = filesOf({ readWith: script.readWith, folders: scratch });
    await comparisonOver({ exec: script.exec, files })(call('old'));
    const folder = folderOf(script.calls[0]?.args ?? []);
    assert.deepEqual(
      removed().sort(),
      [
        join(ESCAPED_TEXT, folder, 'stale-list-1'),
        join(ESCAPED_TEXT, folder, 'stale-list-2'),
        join(OLD_TEXTS, folder),
      ].sort(),
    );
  });

  it('removes them too when the script failed, and still throws its failure', async () => {
    for (const version of ['old', 'new'] as const) {
      const script = scriptOf({ exitCode: 1, output: 'the script broke' });
      const { files, removed } = filesOf({ folders: scratch });
      await assert.rejects(
        comparisonOver({ exec: script.exec, files })(call(version)),
        /ended with 1: the script broke/,
      );
      const folder = folderOf(script.calls[0]?.args ?? []);
      assert.ok(removed().includes(join(ESCAPED_TEXT, folder, 'stale-list-1')), version);
      assert.equal(removed().includes(join(OLD_TEXTS, folder)), version === 'old', version);
    }
  });

  it('removes them too when the records cannot be read, and throws that', async () => {
    const script = scriptOf();
    const { files, removed } = filesOf({ folders: scratch });
    await assert.rejects(comparisonOver({ exec: script.exec, files })(call('new')), /no file/);
    const folder = folderOf(script.calls[0]?.args ?? []);
    assert.deepEqual(removed().sort(), [
      join(ESCAPED_TEXT, folder, 'stale-list-1'),
      join(ESCAPED_TEXT, folder, 'stale-list-2'),
    ]);
  });
});

describe('textMeasureOf', () => {
  const key = JSON.stringify({
    defects: [
      {
        id: 'd1',
        lens: 'diff/correctness',
        file: 'src/a.ts',
        lines: [[1, 3]],
        what: 'a defect',
        severity: 'minor',
      },
    ],
  });
  const caseFolder = join(WORKTREE, 'tasting-room', 'escaped');
  const keyOf = { [join(caseFolder, 'case-a', 'key.json')]: key };
  const measureOver = (more: { git?: Git; exec?: ExecProcess; files?: TextFiles } = {}) =>
    textMeasureOf({
      exec: more.exec ?? scriptOf().exec,
      gitOf: () => more.git ?? gitOf().git,
      checkout: CHECKOUT,
      files: more.files ?? filesOf().files,
    });
  const tree = { repo: 'acme/app', path: WORKTREE };
  /** The records of three runs of case-a, which found its defect or not. */
  const records = (found: boolean) =>
    linesOf(
      ...[1, 2, 3].map((n) =>
        run('case-a', n, found ? [{ ...ROUTE, file: 'src/a.ts', line: 2 }] : []),
      ),
    );

  it('stops a batch that changed more than text, from the files git names since the start', async () => {
    const { git, calls } = gitOf({ diff: `${CORRECTNESS}\0src/engine/route.ts\0` });
    const end = await measureOver({ git })(tree, undefined, signal, BASE, 'batch-12');
    assert.ok(end.ending.kind === 'blocked', JSON.stringify(end.ending));
    assert.match(end.ending.summary, /src\/engine\/route\.ts/);
    assert.deepEqual(
      calls.map(({ cwd, args }) => [cwd, ...args]),
      [[WORKTREE, 'diff', '--name-only', '-z', '--no-renames', BASE, 'HEAD']],
    );
  });

  it("measures the cases of the batch's worktree with both versions, and reports", async () => {
    const script = scriptOf({ exitCode: 0, recordsFor: (v) => records(v === 'new') });
    const { files } = filesOf({ read: keyOf, readWith: script.readWith, folders: ['case-a'] });
    const { git } = gitOf({ diff: `${CORRECTNESS}\0`, lsTree: '' });
    const end = await measureOver({ git, exec: script.exec, files })(
      tree,
      undefined,
      signal,
      BASE,
      'batch-12',
    );
    assert.ok(end.ending.kind === 'succeeded', JSON.stringify(end.ending));
    assert.match(end.measurement ?? '', /^old: found 0, 0, 0 of 1 defects/m);
    assert.match(end.measurement ?? '', /^new: found 1, 1, 1 of 1 defects/m);
    assert.deepEqual(
      script.calls.map(({ args }) => args[args.indexOf('--runs') + 1]),
      ['3', '3'],
    );
  });

  it('names the records of both versions from the batch it is given, the same on a retry', async () => {
    const foldersOf = async (batch: string) => {
      const script = scriptOf({ exitCode: 0, recordsFor: (v) => records(v === 'new') });
      const { files } = filesOf({ read: keyOf, readWith: script.readWith, folders: ['case-a'] });
      const { git } = gitOf({ diff: `${CORRECTNESS}\0`, lsTree: '' });
      await measureOver({ git, exec: script.exec, files })(tree, undefined, signal, BASE, batch);
      return script.calls.map(({ args }) => folderOf(args));
    };
    const first = await foldersOf('batch-12');
    assert.deepEqual(await foldersOf('batch-12'), first);
    const other = await foldersOf('batch-13');
    assert.equal(new Set([...first, ...other]).size, 4, [...first, ...other].join(' '));
  });

  it('measures only the cases the first measuring missed, with the new text, when it is given that measuring', async () => {
    const { git } = gitOf({ diff: `${CORRECTNESS}\0`, lsTree: '' });
    const misses = scriptOf({ exitCode: 0, recordsFor: () => records(false) });
    const first = await measureOver({
      git,
      exec: misses.exec,
      files: filesOf({ read: keyOf, readWith: misses.readWith, folders: ['case-a'] }).files,
    })(tree, undefined, signal, BASE, 'batch-12');
    assert.ok(first.measuring?.kind === 'measured', JSON.stringify(first.measuring));
    assert.deepEqual(first.measuring.missed, ['case-a']);

    const again = scriptOf({ exitCode: 0, recordsFor: () => records(true) });
    const second = await measureOver({
      git,
      exec: again.exec,
      files: filesOf({ read: keyOf, readWith: again.readWith, folders: ['case-a'] }).files,
    })(tree, first.measuring, signal, BASE, 'batch-12');
    assert.ok(second.ending.kind === 'succeeded', JSON.stringify(second.ending));
    assert.deepEqual(
      again.calls.map(({ args }) => again.versionOf(args)),
      ['new'],
    );
    assert.match(second.measurement ?? '', /^old: found 0, 0, 0 of 1 defects/m);
    assert.match(second.measurement ?? '', /^new: found 1, 1, 1 of 1 defects/m);
  });

  it('ends failed, to be tried again, with what git said, when it cannot list the changed files', async () => {
    const { exec, calls } = scriptOf();
    const end = await measureOver({ exec, git: gitOf({ fail: 'diff' }).git })(
      tree,
      undefined,
      signal,
      BASE,
      'batch-12',
    );
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: true,
      reason: 'git diff failed: fatal: diff failed',
    });
    assert.deepEqual(calls, []);
  });

  it('ends failed, to be tried again, when the batch has no start, with no script run', async () => {
    const { exec, calls } = scriptOf();
    const end = await measureOver({ exec })(tree, undefined, signal, undefined, 'batch-12');
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: true,
      reason: 'the batch has no start commit to read the old text at',
    });
    assert.deepEqual(calls, []);
  });
});
