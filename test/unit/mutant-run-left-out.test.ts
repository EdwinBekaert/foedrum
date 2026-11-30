// The test files Brett names that no run can use (ADR 0489), by why: a file git says is missing, a
// folder, or a file git could not tell about, and where the step's summary names them, also when a
// survivor blocks the step. A fake git, fake scratch trees and a fake test run; no process starts
// (ADR 0021).

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { TestRun, TestRunEnd } from '../../src/checks/check-runner.ts';
import { mutated } from '../../src/checks/mutant-run.ts';
import type { MappedReport } from '../../src/checks/red-proof.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import type { AttemptRef } from '../../src/engine/attempt-key.ts';
import type { AttemptEnd, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { MutantsOutDoc } from '../../src/schemas/out-doc.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';
import type { CommitTree } from '../../src/workspace/merge-tree-git.ts';
import { mutantEdit } from '../helpers/mutant-edit.ts';

const t0 = '2026-11-03T12:00:00.000Z';
const deadlineAt = '2026-11-03T12:20:00.000Z';
const clone = join('/work', 'acme.api', 'clone.git');
const base = 'a'.repeat(40);
const head = 'c'.repeat(40);
const ref: AttemptRef = { batchId: '12-1', stepId: 'brett', attempt: 1 };

const worktree = (stepId: string, commit: string) => ({
  repo: 'acme/api',
  path: join('/work', 'acme.api', 'attempts', '12-1', stepId, '1'),
  branch: `foedrum/12-1/${stepId}/1`,
  commit,
});

const events: Event[] = [
  { type: 'batch.ordered', batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt },
  { type: 'batch.recipe_chosen', batchId: '12-1', recipe: 'taste', reason: 'l', source: 'label' },
  { type: 'step.scheduled', batchId: '12-1', stepId: 'implement', attempt: 1, deadlineAt },
  {
    type: 'step.started',
    batchId: '12-1',
    stepId: 'implement',
    attempt: 1,
    at: t0,
    worktree: worktree('implement', base),
  },
  {
    type: 'step.finished',
    batchId: '12-1',
    stepId: 'implement',
    attempt: 1,
    at: t0,
    outcome: { kind: 'succeeded', output: null },
  },
  { type: 'step.scheduled', ...ref, deadlineAt },
  { type: 'step.started', ...ref, at: t0, worktree: worktree('brett', head) },
];

const code = 'export const add = (a, b) => a + b;\n';
const diff = [
  'diff --git a/src/add.mjs b/src/add.mjs',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/src/add.mjs',
  '@@ -0,0 +1,1 @@',
  '+export const add = (a, b) => a + b;',
  '',
].join('\n');

const ok = (stdout: string): GitResult => ({ code: 0, stdout, stderr: '' });

/** What git answers `cat-file -t` for the named paths; any other path is not in the commit. */
const answers: Record<string, GitResult> = {
  'test/unit/add.test.ts': ok('blob\n'),
  'test/unit/folder': ok('tree\n'),
  'test/unit/submodule': ok('commit\n'),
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
  if (args.includes('diff')) return ok(diff);
  if (args.includes('cat-file') && args.includes('-t')) {
    const place = args.find((arg) => arg.startsWith(`${head}:`)) ?? '';
    return (
      answers[place.slice(head.length + 1)] ?? {
        code: 128,
        stdout: '',
        stderr: `fatal: path '${place}' does not exist`,
      }
    );
  }
  if (args.includes('cat-file')) return ok(code);
  return { code: 128, stdout: '', stderr: `fatal: unexpected git ${args.join(' ')}` };
};

const map: MapRead = {
  kind: 'map',
  map: {
    derivedFrom: { globs: ['package.json'], paths: ['package.json'] },
    modules: [
      {
        name: 'api',
        code: ['src/**'],
        tests: { paths: ['test/**'] },
        testReport: { format: 'tap', path: 'report.tap' },
        coverage: 'none',
      },
    ],
  },
};

/** A run whose report has one test that passed. */
const passing: TestRunEnd = {
  kind: 'ran',
  reading: {
    result: 'exited',
    check: 'test',
    command: 'node --test',
    durationMs: 0,
    exitCode: 0,
    tail: '',
  },
  reports: [
    {
      module: 'api',
      other: '',
      tests: [{ name: 'adds two numbers', result: 'passed', leaf: true, detail: '' }],
    },
  ] satisfies MappedReport[],
};

/** The attempt's end, when Brett names `tests` for its one mutant and every run passes. */
const endWith = async (tests: string[], blocking: boolean): Promise<AttemptEnd> => {
  const runner: BrewerRunner = {
    start: () => ({
      ended: Promise.resolve({
        ending: {
          kind: 'succeeded',
          output: { status: 'done', summary: 'Mutants', mutants: [mutantEdit({ tests })] },
        },
      }),
      stop: () => {},
    }),
    progress: () => undefined,
  };
  const tree: CommitTree = async (_commit, use, options = {}) => {
    options.edit?.rewrite(code);
    return use('/scratch/1');
  };
  const testRun: TestRun = async () => passing;
  const wrapped = mutated({
    runner,
    state: () => fold(events),
    mutates: () => true,
    git,
    clone: () => clone,
    testMap: async () => map,
    tree: () => tree,
    testRun,
    platform: 'linux',
    clock: () => new Date(t0),
  });
  const limits = { outDoc: { file: 'mutants.md', schema: MutantsOutDoc }, blocking };
  return wrapped.start({ ref, limits }).ended;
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
