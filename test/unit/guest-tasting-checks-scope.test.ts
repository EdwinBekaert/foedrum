// A claimed pull request's check step reads a failed check on and judges nothing by a test map, so
// a red proof, which needs both, ends blocked on the environment when a person brews the batch with
// a recipe that has one, never as a pass that proved nothing.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createCheckRunner } from '../../src/checks/check-runner.ts';
import { fold } from '../../src/engine/fold.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { APPROVED_HEAD, claimOrigin } from '../helpers/pull-request-claim.ts';

const now = new Date('2026-12-18T12:00:00.000Z');
const deadlineAt = '2026-12-18T12:30:00.000Z';
const batchId = 'web-7';
const worktree = join('/work', 'acme.web', 'attempts', batchId, 'red', '1');

/** One attempt of step `red` of recipe `pale` on a claimed batch, a red proof of `green` or not. */
const claimedRun = async (proves: string | undefined) => {
  const calls: string[] = [];
  const exec: ExecProcess = (file) => {
    calls.push(file);
    return Promise.resolve({ exitCode: 0, stdout: '', stderr: '', output: '' });
  };
  const events = [
    eventBuilders['batch.ordered']({
      batchId,
      order: { issue: 7, repo: 'acme/web' },
      routeBy: deadlineAt,
      claimedPullRequest: claimOrigin(APPROVED_HEAD),
    }),
    recipeChosenBy.label({ batchId, recipe: 'pale', reason: 'a person chose it' }),
    eventBuilders['step.scheduled']({ batchId, stepId: 'red', attempt: 1, deadlineAt }),
    eventBuilders['step.started']({
      batchId,
      stepId: 'red',
      attempt: 1,
      at: now.toISOString(),
      worktree: {
        repo: 'acme/web',
        path: worktree,
        branch: `foedrum/${batchId}/red/1`,
        commit: APPROVED_HEAD,
      },
    }),
  ];
  const runner = createCheckRunner({
    state: () => fold(events),
    checks: {
      find: (recipe, stepId) => (recipe === 'pale' && stepId === 'red' ? ['test'] : undefined),
      any: () => true,
      proves: (recipe, stepId) => (recipe === 'pale' && stepId === 'red' ? proves : undefined),
      redProof: () => undefined,
    },
    repositoryChecks: () => ({
      build: 'npm run build',
      typecheck: 'npm run typecheck',
      lint: 'npm run lint',
      format: 'npm run format',
      test: 'npm test',
    }),
    testReport: () => undefined,
    exec,
    setup: { of: () => ({ command: 'npm ci', timeout: '10m' }), exec },
    git: () => Promise.reject(new Error('a check step reads no commits')),
    clone: () => {
      throw new Error('a check step reads no commits');
    },
    env: { base: { PATH: '/usr/bin' }, forced: {} },
    clock: () => now,
    platform: 'linux',
    sandbox: true,
  });
  const end = await runner.start({
    ref: { batchId, stepId: 'red', attempt: 1 },
    limits: { outDoc: { file: 'out.md', schema: undefined as never } },
  }).ended;
  return { calls, end };
};

describe('the check step of a claimed pull request and a red proof', () => {
  it('ends blocked on the environment, naming the step and the recipe, and runs nothing', async () => {
    const { calls, end } = await claimedRun('green');
    assert.deepEqual(calls, []);
    assert.equal(end.ending.kind, 'blocked');
    assert.equal(end.ending.kind === 'blocked' ? end.ending.blockerKind : undefined, 'environment');
    assert.match(
      end.ending.kind === 'blocked' ? end.ending.summary : '',
      /step red of recipe pale is a red proof/,
    );
  });

  it('runs the setup and the checks of a step that proves nothing', async () => {
    const { calls, end } = await claimedRun(undefined);
    assert.deepEqual(calls, ['npm ci', 'npm test']);
    assert.equal(end.ending.kind, 'succeeded');
  });
});
