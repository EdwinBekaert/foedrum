// The edges of a Brett attempt's mutant run (ADR 0489): a batch with no start in the repository, a
// test whose name is blanks, and a checked-out file that no longer holds the mutant's line. A fake
// git, fake scratch trees and a fake test run.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { TestRun, TestRunEnd } from '../../src/checks/check-runner.ts';
import { mutated } from '../../src/checks/mutant-run.ts';
import type { MappedReport } from '../../src/checks/red-proof.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import type { AttemptRef } from '../../src/engine/attempt-key.ts';
import type { AttemptEnd, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { fold, type State } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { MutantsOutDoc } from '../../src/schemas/out-doc.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';
import type { CommitTree } from '../../src/workspace/merge-tree-git.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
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
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'taste', reason: 'l' }),
  eventBuilders['step.scheduled']({
    batchId: '12-1',
    stepId: 'implement',
    attempt: 1,
    deadlineAt,
  }),
  eventBuilders['step.started']({
    batchId: '12-1',
    stepId: 'implement',
    attempt: 1,
    at: t0,
    worktree: worktree('implement', base),
  }),
  eventBuilders['step.finished']({
    batchId: '12-1',
    stepId: 'implement',
    attempt: 1,
    at: t0,
    outcome: { kind: 'succeeded', output: null },
  }),
  eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
  eventBuilders['step.started']({ ...ref, at: t0, worktree: worktree('brett', head) }),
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

const git: Git = async (_cwd, args) => {
  if (args.includes('diff')) return ok(diff);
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

const runner: BrewerRunner = {
  start: () => ({
    ended: Promise.resolve({
      ending: {
        kind: 'succeeded',
        output: { status: 'done', summary: 'Mutants', mutants: [mutantEdit()] },
      },
    }),
    stop: () => {},
  }),
  progress: () => undefined,
};

const exited = (exitCode: number) =>
  ({
    result: 'exited',
    check: 'test',
    command: 'node --test',
    durationMs: 0,
    exitCode,
    tail: '',
  }) as const;

/** A run whose report has one test, named `name`, that passed or failed. */
const ranWith = (name: string, failed: boolean): TestRunEnd => {
  const reports: MappedReport[] = [
    {
      module: 'api',
      other: '',
      tests: [{ name, result: failed ? 'failed' : 'passed', leaf: true, detail: '' }],
    },
  ];
  return { kind: 'ran', reading: exited(failed ? 1 : 0), reports };
};

/** The attempt's end, `runs` giving each run's end by whether its tree holds an edit. */
const endWith = async ({
  state = fold(events),
  runs,
  checkedOut = code,
}: {
  state?: State;
  runs: (edited: boolean) => TestRunEnd;
  checkedOut?: string;
}): Promise<AttemptEnd> => {
  const edited = new Set<string>();
  let opened = 0;
  const tree: CommitTree = async (_commit, use, options = {}) => {
    opened += 1;
    const path = join('/scratch', String(opened));
    if (options.edit !== undefined) {
      edited.add(path);
      options.edit.rewrite(checkedOut);
    }
    return use(path);
  };
  const testRun: TestRun = async (at) => runs(edited.has(at.path));
  const wrapped = mutated({
    runner,
    state: () => state,
    mutates: () => true,
    git,
    clone: () => clone,
    testMap: async () => map,
    tree: () => tree,
    testRun,
    platform: 'linux',
    clock: () => new Date(t0),
  });
  const limits = { outDoc: { file: 'mutants.md', schema: MutantsOutDoc }, blocking: false };
  return wrapped.start({ ref, limits }).ended;
};

describe('mutated, the edges of a run (ADR 0489)', () => {
  it('leaves a mutant not judged, with the reason, when the batch has no start in the repository', async () => {
    const state = fold(events);
    const batch = state.batches.get('12-1');
    assert.ok(batch !== undefined);
    const { starts: _starts, ...withoutStarts } = batch;
    const ended = await endWith({
      state: { ...state, batches: new Map([['12-1', withoutStarts]]) },
      runs: () => {
        throw new Error('no run may start');
      },
    });
    assert.deepStrictEqual(
      ended.mutants?.map(({ verdict }) => verdict),
      [{ kind: 'notJudged', why: 'the batch has no start in acme/api' }],
    );
  });

  it('names a mutant killed by a test whose name is blanks, so its record says so', async () => {
    const ended = await endWith({ runs: (edited) => ranWith('   ', edited) });
    assert.deepStrictEqual(
      ended.mutants?.map(({ verdict }) => verdict),
      [{ kind: 'killed', by: '(a name of blanks)' }],
    );
  });

  it('leaves a mutant not judged when the file checked out no longer holds its line', async () => {
    const ended = await endWith({
      checkedOut: 'export const other = 1;\n',
      runs: () => ranWith('adds two numbers', false),
    });
    const [verdict] = ended.mutants?.map(({ verdict }) => verdict) ?? [];
    assert.equal(verdict?.kind, 'notJudged');
    assert.match(verdict?.kind === 'notJudged' ? verdict.why : '', /^its test run failed: /);
  });
});
