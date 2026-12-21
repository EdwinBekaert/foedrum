// How a Brett attempt's mutant run reads the lines the change only moved: git's coloured diff of the
// change, asked for once, and a mutant not judged when git cannot give it. A fake git, fake scratch
// trees and a fake test run.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { TestRun } from '../../src/checks/check-runner.ts';
import { mutated } from '../../src/checks/mutant-run.ts';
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

/** git where the plain diff reads and the coloured one fails with `stderr`. */
const colourFails =
  (stderr: string): Git =>
  async (_cwd, args) => {
    if (args.includes('--color=always')) return { code: 128, stdout: '', stderr };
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

const endWith = async (git: Git): Promise<AttemptEnd> => {
  const tree: CommitTree = async (_commit, use) => use(join('/scratch', '1'));
  const testRun: TestRun = async () => {
    throw new Error('no run may start');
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
  return wrapped.start({ ref, limits }).ended;
};

describe('mutated, the coloured read of the change', () => {
  it('leaves a mutant not judged, with git’s reason, when the coloured diff cannot be read', async () => {
    const ended = await endWith(colourFails('fatal: no colour'));
    assert.deepStrictEqual(
      ended.mutants?.map(({ verdict }) => verdict),
      [
        {
          kind: 'notJudged',
          why: 'the moved lines of the change cannot be read: fatal: no colour',
        },
      ],
    );
  });

  it('names git’s exit code when it gave no reason', async () => {
    const ended = await endWith(colourFails(''));
    assert.deepStrictEqual(
      ended.mutants?.map(({ verdict }) => verdict),
      [
        {
          kind: 'notJudged',
          why: 'the moved lines of the change cannot be read: git exited with 128',
        },
      ],
    );
  });
});
