// The unmutated run of the whole test check, which a survivor's confirming run is judged against
// (ADR 1759): when it does not pass, the survivor is not judged and no confirming run is spent. A
// fake git, fake scratch trees and a fake test run.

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
  eventBuilders['step.scheduled']({ batchId: '12-1', stepId: 'implement', attempt: 1, deadlineAt }),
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

/** A passing run whose report has one test, and the files it ran when it was scoped. */
const passing = (files?: readonly string[]): TestRunEnd => {
  const reports: MappedReport[] = [
    {
      module: 'api',
      other: '',
      tests: [{ name: 'adds two numbers', result: 'passed', leaf: true, detail: '' }],
    },
  ];
  return { kind: 'ran', reading: exited(0), reports, ...(files === undefined ? {} : { files }) };
};

/** The attempt's end and each run's scope and tree, `runs` answering by whether the run is scoped. */
const endWith = async (
  runs: (scoped: boolean) => TestRunEnd,
): Promise<{ ended: AttemptEnd; ran: { scoped: boolean; edited: boolean }[] }> => {
  const edited = new Set<string>();
  const ran: { scoped: boolean; edited: boolean }[] = [];
  let opened = 0;
  const tree: CommitTree = async (_commit, use, options = {}) => {
    opened += 1;
    const path = join('/scratch', String(opened));
    if (options.edit !== undefined) {
      edited.add(path);
      options.edit.rewrite(code);
    }
    return use(path);
  };
  const testRun: TestRun = async (at, _modules, _deadline, _signal, scope) => {
    const call = { scoped: scope?.files !== undefined, edited: edited.has(at.path) };
    ran.push(call);
    return runs(call.scoped);
  };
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
  const limits = { outDoc: { file: 'mutants.md', schema: MutantsOutDoc }, blocking: false };
  return { ended: await wrapped.start({ ref, limits }).ended, ran };
};

describe('mutated, the unmutated whole check a survivor is judged against (ADR 1759)', () => {
  it('leaves a survivor not judged, and runs no confirming run, when the unmutated whole check did not run', async () => {
    const { ended, ran } = await endWith((scoped) =>
      scoped ? passing(['test/unit/add.test.ts']) : { kind: 'unrun', why: 'no shell' },
    );
    assert.deepStrictEqual(
      ended.mutants?.map(({ verdict }) => verdict),
      [{ kind: 'notJudged', why: 'the whole-check baseline did not run: no shell' }],
    );
    // The unmutated files, the mutant's run, and the unmutated whole check; no confirming run.
    assert.deepStrictEqual(ran, [
      { scoped: true, edited: false },
      { scoped: true, edited: true },
      { scoped: false, edited: false },
    ]);
  });
});
