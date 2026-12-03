// A red proof of a repository that foedrum.jsonc gives no checks at all is blocked on the
// environment, running nothing (ADR 0512, ADR 0242).

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createCheckRunner } from '../../src/checks/check-runner.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import { fold } from '../../src/engine/fold.ts';
import type { StepChecks } from '../../src/engine/recipe-files.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { Git } from '../../src/workspace/git.ts';

const ref = { batchId: '12-1', stepId: 'red', attempt: 1 };
const deadlineAt = '2026-10-18T12:30:00.000Z';
const gaugeStart = 'a'.repeat(40);
const gaugeTip = 'e'.repeat(40);
const redTree = join('/work', 'acme.api', 'attempts', '12-1', 'red', '1');

const events: Event[] = [
  { type: 'batch.ordered', batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt },
  { type: 'batch.recipe_chosen', batchId: '12-1', recipe: 'nip', reason: 'l', source: 'label' },
  { type: 'step.scheduled', batchId: '12-1', stepId: 'gauge', attempt: 1, deadlineAt },
  {
    type: 'step.started',
    at: '2026-10-15T12:00:00.000Z',
    batchId: '12-1',
    stepId: 'gauge',
    attempt: 1,
    worktree: {
      repo: 'acme/api',
      path: join('/work', 'acme.api', 'attempts', '12-1', 'gauge', '1'),
      branch: 'foedrum/12-1/gauge/1',
      commit: gaugeStart,
    },
  },
  {
    type: 'step.finished',
    at: '2026-10-15T12:00:00.000Z',
    batchId: '12-1',
    stepId: 'gauge',
    attempt: 1,
    outcome: { kind: 'succeeded', output: null },
    tip: gaugeTip,
  },
  { type: 'step.scheduled', ...ref, deadlineAt },
  {
    type: 'step.started',
    at: '2026-10-15T12:00:00.000Z',
    ...ref,
    worktree: {
      repo: 'acme/api',
      path: redTree,
      branch: 'foedrum/12-1/red/1',
      commit: 'b'.repeat(40),
    },
  },
];

const moduleMap: MapRead = {
  kind: 'map',
  map: {
    derivedFrom: { globs: ['**/package.json'], paths: ['package.json'] },
    modules: [
      {
        name: 'api',
        code: ['src/**'],
        tests: { paths: ['test/**'] },
        testReport: { format: 'tap', path: 'test.tap' },
        coverage: 'none',
      },
    ],
  },
};

const gaugeDiff = [
  'diff --git a/test/add.test.mjs b/test/add.test.mjs',
  '--- /dev/null',
  '+++ b/test/add.test.mjs',
  '@@ -0,0 +1,3 @@',
  "+test('adds two numbers', () => {",
  '+  assert.equal(add(1, 2), 3);',
  '+});',
  '',
].join('\n');

describe('createCheckRunner: the red proof of a repository with no checks (ADR 0512)', () => {
  it('is blocked on the environment, running nothing, when foedrum.jsonc gives the repository no checks', async () => {
    const ran: string[] = [];
    const exec: ExecProcess = (file) => {
      ran.push(file);
      return Promise.resolve({ exitCode: 0, stdout: '', stderr: '', output: '' });
    };
    const git: Git = (_cwd, args) =>
      Promise.resolve({
        code: 0,
        stdout: args.includes('--diff-filter=D') || args[0] === 'ls-tree' ? '' : gaugeDiff,
        stderr: '',
      });
    const checks: StepChecks = {
      find: () => ['test'],
      any: () => true,
      proves: (_recipe, stepId) => (stepId === 'red' ? 'gauge' : undefined),
      redProof: () => ({ id: 'red', of: 'gauge' }),
    };
    const runner = createCheckRunner({
      state: () => fold(events),
      checks,
      repositoryChecks: () => undefined,
      testReport: () => undefined,
      exec,
      git,
      clone: () => join('/work', 'acme.api', 'clone.git'),
      reports: { clear: () => {}, read: () => ({ kind: 'missing' }) },
      env: { base: {}, forced: {} },
      clock: () => new Date('2026-10-18T12:00:00.000Z'),
      platform: 'linux',
      testMap: {
        at: async () => moduleMap,
        reports: () => ({ paths: [] }),
        realPath: (path: string) => path,
        isFolder: () => false,
        manifests: async () => ({ kind: 'fresh' }),
        touched: async () => ({ paths: [] }),
      },
    });
    const end = await runner.start({
      ref,
      limits: { outDoc: { file: 'out.md', schema: undefined as never } },
    }).ended;
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: 'foedrum.jsonc gives acme/api no test check',
    });
    assert.deepEqual(ran, []);
  });
});
