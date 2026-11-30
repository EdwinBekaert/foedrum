// The test files Brett names that no run can use (ADR 0489), by why: a file git says is missing, a
// folder, or a file git could not tell about, and where the step's summary names them, also when a
// survivor blocks the step. A fake git, fake scratch trees and a fake test run; no process starts
// (ADR 0021).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { TestRun } from '../../src/checks/check-runner.ts';
import { mutated } from '../../src/checks/mutant-run.ts';
import type { AttemptEnd, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { fold } from '../../src/engine/fold.ts';
import { MutantsOutDoc } from '../../src/schemas/out-doc.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';
import type { CommitTree } from '../../src/workspace/merge-tree-git.ts';
import {
  BRETT,
  brettEvents,
  brettMap,
  CLONE,
  CODE,
  DIFF,
  gitOk,
  HEAD,
  passingRun,
  T0,
} from '../helpers/brett-mutated.ts';
import { mutantEdit } from '../helpers/mutant-edit.ts';

/** What git answers `cat-file -t` for the named paths; any other path is not in the commit. */
const answers: Record<string, GitResult> = {
  'test/unit/add.test.ts': gitOk('blob\n'),
  'test/unit/folder': gitOk('tree\n'),
  'test/unit/submodule': gitOk('commit\n'),
  'test/unit/slow.test.ts': {
    code: null,
    stdout: '',
    stderr: 'git timed out after 10000 ms',
    killed: 'timed-out',
  },
  'test/unit/signalled.test.ts': {
    code: null,
    stdout: '',
    stderr: '',
  },
  'test/unit/broken.test.ts': {
    code: 128,
    stdout: '',
    stderr: 'fatal: Not a valid object name',
    killed: 'stopped',
  },
};

const git: Git = async (_cwd, args) => {
  if (args.includes('diff')) return gitOk(DIFF);
  if (args.includes('cat-file') && args.includes('-t')) {
    const place = args.find((arg) => arg.startsWith(`${HEAD}:`)) ?? '';
    return (
      answers[place.slice(HEAD.length + 1)] ?? {
        code: 128,
        stdout: '',
        stderr: `fatal: path '${place}' does not exist`,
      }
    );
  }
  if (args.includes('cat-file')) return gitOk(CODE);
  return { code: 128, stdout: '', stderr: `fatal: unexpected git ${args.join(' ')}` };
};

/** The attempt's end, when Brett names `tests` for its one mutant and every run passes. */
const endWith = async (
  tests: string[],
  blocking: boolean,
  summary = 'Mutants',
): Promise<AttemptEnd> => {
  const runner: BrewerRunner = {
    start: () => ({
      ended: Promise.resolve({
        ending: {
          kind: 'succeeded',
          // An out doc with no summary reaches the engine as the model wrote it.
          output: {
            status: 'done',
            ...(summary === '' ? {} : { summary }),
            mutants: [mutantEdit({ tests })],
          },
        },
      }),
      stop: () => {},
    }),
    progress: () => undefined,
  };
  const tree: CommitTree = async (_commit, use, treeOptions = {}) => {
    treeOptions.edit?.rewrite(CODE);
    return use('/scratch/1');
  };
  const testRun: TestRun = async () => passingRun;
  const wrapped = mutated({
    runner,
    state: () => fold(brettEvents),
    mutates: () => true,
    git,
    clone: () => CLONE,
    testMap: async () => brettMap,
    tree: () => tree,
    testRun,
    platform: 'linux',
    clock: () => new Date(T0),
  });
  const limits = { outDoc: { file: 'mutants.md', schema: MutantsOutDoc }, blocking };
  return wrapped.start({ ref: BRETT, limits }).ended;
};

const summaryOf = ({ ending }: AttemptEnd): string => {
  if (ending.kind === 'blocked') return ending.summary;
  const output = ending.kind === 'succeeded' ? ending.output : undefined;
  return typeof output === 'object' && output !== null && 'summary' in output
    ? String(output.summary)
    : '';
};

describe('mutated, why a test file Brett named is left out (ADR 0489)', () => {
  const named = [
    'test/unit/add.test.ts',
    'test/unit/missing.test.ts',
    'test/unit/slow.test.ts',
    'test/unit/broken.test.ts',
    'test/unit/folder',
    'test/unit/submodule',
  ];

  it('says a file git cannot tell about is that, a missing file is missing, and a folder is no file', async () => {
    const summary = summaryOf(await endWith(named, false));
    assert.match(
      summary,
      /"test\/unit\/missing\.test\.ts" \(not in the attempt's commit\)/,
      'a missing file is not in the commit',
    );
    assert.match(
      summary,
      /"test\/unit\/slow\.test\.ts" \(git could not tell if it is in the attempt's commit: git timed out after 10000 ms\)/,
      'a git that timed out has not said the file is missing',
    );
    // A git stopped with a code of 128 is not a missing file either: it did not finish.
    assert.match(
      summary,
      /"test\/unit\/broken\.test\.ts" \(git could not tell if it is in the attempt's commit: fatal: Not a valid object name\)/,
    );
    assert.match(summary, /"test\/unit\/folder" \(not a file in the attempt's commit\)/);
    assert.match(summary, /"test\/unit\/submodule" \(not a file in the attempt's commit\)/);
    // The file git said is a blob is used, not left out.
    assert.doesNotMatch(summary, /"test\/unit\/add\.test\.ts"/);
  });

  it("records a mutant that names only a file git could not tell about as not judged, with git's reason", async () => {
    for (const [file, reason] of [
      ['test/unit/slow.test.ts', 'git timed out after 10000 ms'],
      ['test/unit/broken.test.ts', 'fatal: Not a valid object name'],
      // A git that ended by a signal, which the runner did not kill, said nothing either.
      ['test/unit/signalled.test.ts', 'git exited with no code'],
    ] as const) {
      const ended = await endWith([file], false);
      assert.deepStrictEqual(
        ended.mutants?.map(({ verdict }) => verdict),
        [
          {
            kind: 'notJudged',
            why: `"${file}": git could not tell if it is in the attempt's commit: ${reason}`,
          },
        ],
        file,
      );
    }
  });

  it('records a mutant that names a file git could not tell about, and a missing one, as not judged', async () => {
    const ended = await endWith(['test/unit/missing.test.ts', 'test/unit/slow.test.ts'], false);
    assert.deepStrictEqual(
      ended.mutants?.map(({ verdict }) => verdict.kind),
      ['notJudged'],
    );
  });

  it('records a mutant that names only a missing file as not covered', async () => {
    const ended = await endWith(['test/unit/missing.test.ts'], false);
    assert.deepStrictEqual(
      ended.mutants?.map(({ verdict }) => verdict),
      [{ kind: 'notCovered' }],
    );
  });

  it('runs a mutant that names a file git could not tell about beside one it could', async () => {
    const ended = await endWith(['test/unit/slow.test.ts', 'test/unit/add.test.ts'], false);
    assert.deepStrictEqual(
      ended.mutants?.map(({ verdict }) => verdict.kind),
      ['survived'],
    );
  });

  it('leaves an out doc with no summary as it is: its mutants are not read, so none is named', async () => {
    const ended = await endWith(['test/unit/missing.test.ts'], false, '');
    assert.equal(ended.ending.kind, 'succeeded');
    assert.equal(ended.mutants, undefined);
    assert.equal(summaryOf(ended), '');
  });
});

describe('mutated, the files left out when a survivor blocks the step (ADR 0489)', () => {
  it('names them in the blocked summary, after the survivors', async () => {
    const ended = await endWith(['test/unit/add.test.ts', 'test/unit/missing.test.ts'], true);
    assert.equal(ended.ending.kind, 'blocked');
    const summary = summaryOf(ended);
    assert.match(summary, /^the tests let a mutant survive: /);
    assert.match(
      summary,
      / Test files Brett named that no run used: "test\/unit\/missing\.test\.ts" \(not in the attempt's commit\)\.$/,
    );
  });

  it('names no file in the blocked summary when none was left out', async () => {
    const ended = await endWith(['test/unit/add.test.ts'], true);
    assert.equal(ended.ending.kind, 'blocked');
    assert.doesNotMatch(summaryOf(ended), /Test files Brett named that no run used/);
  });
});
