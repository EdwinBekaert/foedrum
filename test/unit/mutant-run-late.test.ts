// A Brett attempt whose step's deadline is near when its mutants are to run (ADR 0489): the unmutated
// run of a set of files, which each mutant of it is judged against, has no time left to start, so
// no run starts and the mutant is not judged. A fake git, fake scratch trees and a fake test run.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { TestRun } from '../../src/checks/check-runner.ts';
import { mutated } from '../../src/checks/mutant-run.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import type { AttemptRef } from '../../src/engine/attempt-key.ts';
import type { BrewerRunner } from '../../src/engine/brewer-runner.ts';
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

/** The clone: the change from `base` to `head`, the code, and the test file Brett names. */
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
        output: {
          status: 'done',
          summary: 'Mutants',
          mutants: [
            mutantEdit({
              original: 'export const add = (a, b) => a + b;',
              replacement: 'export const add = (a, b) => a - b;',
            }),
          ],
        },
      },
    }),
    stop: () => {},
  }),
  progress: () => undefined,
};

describe('mutated, a step whose deadline is near (ADR 0489)', () => {
  it('starts no run for a set of files when the last time a run may end has come, and judges nothing', async () => {
    const opened: string[] = [];
    const tree: CommitTree = async (commit, use) => {
      opened.push(commit);
      return use('/scratch/1');
    };
    let ran = 0;
    const testRun: TestRun = async () => {
      ran += 1;
      throw new Error('no run may start');
    };
    // Half a minute before the step's deadline, inside the minute every run must end before it.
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
      clock: () => new Date(Date.parse(deadlineAt) - 30_000),
    });
    const limits = { outDoc: { file: 'mutants.md', schema: MutantsOutDoc }, blocking: true };
    const ended = await wrapped.start({ ref, limits }).ended;
    assert.equal(ended.ending.kind, 'succeeded');
    assert.deepStrictEqual(
      ended.mutants?.map(({ verdict }) => verdict),
      [{ kind: 'notJudged', why: "the step's deadline came before the baseline could run" }],
    );
    assert.deepStrictEqual(opened, []);
    assert.equal(ran, 0);
  });
});
