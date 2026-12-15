// The tasting comparison of a measuring step on the real machine (ADR 1770): the commands it builds
// for the script of the checkout, the files of the old text it writes, and the records it reads
// back. No process starts: exec and git are fakes that record the calls.

import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  nodeFiles,
  type TextFiles,
  textComparisonOf,
  textMeasureOf,
} from '../../src/checks/text-comparison.ts';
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
});

const CHECKOUT = join('/foedrum', 'checkout');
const WORKTREE = join('/work', 'acme.app', 'attempts', '12-1', 'measure', '1');
const BASE = 'b'.repeat(40);
const SCRIPT = join(CHECKOUT, 'scripts', 'tasting-compare.ts');
const recordsOf = (name: string) =>
  join(CHECKOUT, '.foedrum', 'tmp', 'tasting-compare', 'escaped-text', name, 'results.jsonl');

/** In-memory files: what was written, what is read, and the case folders of the checkout. */
const filesOf = (read: Record<string, string> = {}, folders: string[] = []) => {
  const written = new Map<string, string>();
  const files: TextFiles = {
    folders: () => folders,
    read: (path) => {
      const text = read[path] ?? written.get(path);
      if (text === undefined) throw new Error(`no file ${path}`);
      return text;
    },
    write: (path, text) => void written.set(path, text),
  };
  return { files, written };
};

const execOf = (answer: { exitCode: number | null; output?: string } = { exitCode: 0 }) => {
  const calls: { file: string; args: readonly string[]; cwd: string; signal?: AbortSignal }[] = [];
  const exec: ExecProcess = async (file, args, options) => {
    calls.push({
      file,
      args,
      cwd: options.cwd,
      ...(options.signal ? { signal: options.signal } : {}),
    });
    const output = answer.output ?? '';
    return { exitCode: answer.exitCode, stdout: output, stderr: '', output };
  };
  return { exec, calls };
};

/** A git that answers each command by its first word, and keeps what it was asked. */
const gitOf = (
  answers: { lsTree?: string; diff?: string; show?: Record<string, string>; fail?: string } = {},
) => {
  const calls: { cwd: string; args: readonly string[] }[] = [];
  const git: Git = async (cwd, args) => {
    calls.push({ cwd, args });
    const [word = ''] = args;
    if (word === answers.fail) return { code: 1, stdout: '', stderr: `fatal: ${word} failed\n` };
    if (word === 'ls-tree') return { code: 0, stdout: answers.lsTree ?? '', stderr: '' };
    if (word === 'diff') return { code: 0, stdout: answers.diff ?? '', stderr: '' };
    const spec = String(args[1]);
    return { code: 0, stdout: answers.show?.[spec] ?? `text of ${spec}`, stderr: '' };
  };
  return { git, calls };
};

const signal = new AbortController().signal;

const comparisonOver = (
  more: { base?: string | undefined; exec?: ExecProcess; git?: Git; files?: TextFiles } = {},
) =>
  textComparisonOf({
    exec: more.exec ?? execOf().exec,
    git: more.git ?? gitOf().git,
    checkout: CHECKOUT,
    worktree: WORKTREE,
    base: 'base' in more ? more.base : BASE,
    nameOf: (version) => `${version}-7`,
    files: more.files ?? filesOf().files,
    signal,
  });

describe('textComparisonOf', () => {
  it("runs the checkout's script on the cases with the worktree's lenses for the new text, and reads its records", async () => {
    const { exec, calls } = execOf();
    const { files } = filesOf({
      [recordsOf('new-7')]: [run('stale-list', 1, [ROUTE, BRIEF]), run('stale-list', 2, [ROUTE])]
        .map((record) => JSON.stringify(record))
        .join('\n'),
    });
    const runs = await comparisonOver({ exec, files })({
      version: 'new',
      cases: ['stale-list', 'answer-refusal'],
      runs: 2,
      blinded: true,
    });
    assert.deepEqual(calls, [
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
          'new-7',
        ],
        cwd: CHECKOUT,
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
    const { exec, calls } = execOf();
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
    const { files, written } = filesOf({ [recordsOf('old-7')]: '' });
    await comparisonOver({ exec, git, files })({
      version: 'old',
      cases: ['stale-list'],
      runs: 3,
      blinded: true,
    });
    const folder = join(CHECKOUT, '.foedrum', 'tmp', 'text-measure', 'old-7');
    assert.deepEqual(
      [...written],
      [
        [join(folder, 'diff/correctness.md'), 'old correctness'],
        [join(folder, 'plan/sizing.md'), 'old sizing'],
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
    assert.equal(calls[0]?.args[calls[0].args.indexOf('--texts') + 1], folder);
    assert.equal(calls[0]?.args[calls[0].args.indexOf('--folder') + 1], 'old-7');
  });

  it('throws what git said when it cannot list or show the old lenses', async () => {
    const call = { version: 'old', cases: ['stale-list'], runs: 3, blinded: true } as const;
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
    const { exec, calls } = execOf();
    const call = { version: 'old', cases: ['stale-list'], runs: 3, blinded: true } as const;
    await assert.rejects(comparisonOver({ exec, base: undefined })(call), /no start commit/);
    await assert.rejects(comparisonOver({ exec, base: '--output=x' })(call), /no start commit/);
    assert.deepEqual(calls, []);
  });

  it('throws the end of the output of a script that failed, and when it ended with no code', async () => {
    const call = { version: 'new', cases: ['stale-list'], runs: 3, blinded: true } as const;
    const long = `${'x'.repeat(600)}the end`;
    await assert.rejects(
      comparisonOver({ exec: execOf({ exitCode: 1, output: long }).exec })(call),
      (error: Error) =>
        error.message.startsWith('the tasting comparison of the new text ended with 1: ') &&
        error.message.endsWith('the end') &&
        error.message.length < 600,
    );
    await assert.rejects(
      comparisonOver({ exec: execOf({ exitCode: null }).exec })(call),
      /ended with no exit code/,
    );
  });

  it('throws when the script left no records, and when a record is not one', async () => {
    const call = { version: 'new', cases: ['stale-list'], runs: 3, blinded: true } as const;
    await assert.rejects(comparisonOver()(call), /no file/);
    const { files } = filesOf({
      [recordsOf('new-7')]: '{"setup":"stale-list","run":0,"attempts":[]}',
    });
    await assert.rejects(comparisonOver({ files })(call));
  });
});

describe('textMeasureOf', () => {
  const key = JSON.stringify({
    defects: [
      { id: 'd1', lens: 'diff/correctness', file: 'src/a.ts', lines: [[1, 3]], what: 'a defect' },
    ],
  });
  const caseFolder = join(CHECKOUT, 'tasting-room', 'escaped');
  const measureOver = (more: { git?: Git; exec?: ExecProcess; files?: TextFiles } = {}) =>
    textMeasureOf({
      exec: more.exec ?? execOf().exec,
      git: more.git ?? gitOf().git,
      checkout: CHECKOUT,
      nameOf: (version) => `${version}-7`,
      files: more.files ?? filesOf({}, []).files,
    });
  const tree = { repo: 'acme/app', path: WORKTREE };

  it('stops a batch that changed more than text, from the files git names since the start', async () => {
    const { git, calls } = gitOf({ diff: `${CORRECTNESS}\0src/engine/route.ts\0` });
    const end = await measureOver({ git })(tree, undefined, signal, BASE);
    assert.ok(end.ending.kind === 'blocked', JSON.stringify(end.ending));
    assert.match(end.ending.summary, /src\/engine\/route\.ts/);
    assert.deepEqual(
      calls.map(({ cwd, args }) => [cwd, ...args]),
      [[WORKTREE, 'diff', '--name-only', '-z', '--no-renames', BASE, 'HEAD']],
    );
  });

  it('measures the cases of the checkout with both versions, and reports', async () => {
    const records = (found: boolean) =>
      [1, 2, 3]
        .map((n) =>
          JSON.stringify(run('case-a', n, found ? [{ ...ROUTE, file: 'src/a.ts', line: 2 }] : [])),
        )
        .join('\n');
    const { files } = filesOf(
      {
        [join(caseFolder, 'case-a', 'key.json')]: key,
        [recordsOf('old-7')]: records(false),
        [recordsOf('new-7')]: records(true),
      },
      ['case-a'],
    );
    const { exec, calls } = execOf();
    const { git } = gitOf({ diff: `${CORRECTNESS}\0`, lsTree: '' });
    const end = await measureOver({ git, exec, files })(tree, undefined, signal, BASE);
    assert.ok(end.ending.kind === 'succeeded', JSON.stringify(end.ending));
    assert.match(end.measurement ?? '', /^old: found 0, 0, 0 of 1 defects/m);
    assert.match(end.measurement ?? '', /^new: found 1, 1, 1 of 1 defects/m);
    assert.deepEqual(
      calls.map(({ args }) => args[args.indexOf('--runs') + 1]),
      ['3', '3'],
    );
  });

  it('measures only the cases the first measuring missed, with the new text, when it is given that measuring', async () => {
    const records = (found: boolean) =>
      [1, 2, 3]
        .map((n) =>
          JSON.stringify(run('case-a', n, found ? [{ ...ROUTE, file: 'src/a.ts', line: 2 }] : [])),
        )
        .join('\n');
    const keyOf = { [join(caseFolder, 'case-a', 'key.json')]: key };
    const { git } = gitOf({ diff: `${CORRECTNESS}\0`, lsTree: '' });
    const first = await measureOver({
      git,
      files: filesOf(
        { ...keyOf, [recordsOf('old-7')]: records(false), [recordsOf('new-7')]: records(false) },
        ['case-a'],
      ).files,
    })(tree, undefined, signal, BASE);
    assert.ok(first.measuring?.kind === 'measured', JSON.stringify(first.measuring));
    assert.deepEqual(first.measuring.missed, ['case-a']);

    const { exec, calls } = execOf();
    const second = await measureOver({
      git,
      exec,
      files: filesOf({ ...keyOf, [recordsOf('new-7')]: records(true) }, ['case-a']).files,
    })(tree, first.measuring, signal, BASE);
    assert.ok(second.ending.kind === 'succeeded', JSON.stringify(second.ending));
    assert.deepEqual(
      calls.map(({ args }) => args[args.indexOf('--folder') + 1]),
      ['new-7'],
    );
    assert.match(second.measurement ?? '', /^old: found 0, 0, 0 of 1 defects/m);
    assert.match(second.measurement ?? '', /^new: found 1, 1, 1 of 1 defects/m);
  });

  it('ends failed, to be tried again, with what git said, when it cannot list the changed files', async () => {
    const { exec, calls } = execOf();
    const end = await measureOver({ exec, git: gitOf({ fail: 'diff' }).git })(
      tree,
      undefined,
      signal,
      BASE,
    );
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: true,
      reason: 'git diff failed: fatal: diff failed',
    });
    assert.deepEqual(calls, []);
  });

  it('ends failed, to be tried again, when the batch has no start, with no script run', async () => {
    const { exec, calls } = execOf();
    const end = await measureOver({ exec })(tree, undefined, signal, undefined);
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: true,
      reason: 'the batch has no start commit to read the old text at',
    });
    assert.deepEqual(calls, []);
  });
});
