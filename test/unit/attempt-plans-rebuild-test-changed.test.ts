// Where the testChanged line of a rebuilt attempt starts (#1957): an attempt that ended with no tip
// reads the base its own start merge brought in, one that ended at a tip reads the merges on the
// line to that tip. The files are fakes.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { baseMergeKey } from '../../src/engine/base-merge.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { recipeText, writerFile } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const deadlineAt = '2026-10-17T13:00:00.000Z';
const sessionId = ['0f8fad5b', 'd9cb', '469f', 'a165', '70867728950e'].join('-');
const ref = { batchId: '12-1', stepId: 'implement', attempt: 1 };
const batchStart = 'a'.repeat(40);
const ownStart = 'c'.repeat(40);
const mergedBase = 'b'.repeat(40);
const mergeCommit = 'd'.repeat(40);
const endTip = 'e'.repeat(40);
const worktree = {
  repo: 'acme/api',
  path: join('/work', 'implement-1'),
  branch: 'foedrum/12-1/implement/1',
  commit: ownStart,
};
const checks = {
  build: null,
  typecheck: null,
  lint: null,
  format: null,
  test: 'npm test',
  testChanged: 'node scripts/test-changed.ts --base {base} --merged {merged}',
};

/** The batch started at map#1; implement#1 started later, merged the base at its start, and ended. */
const finishedAttempt = (tip: string | undefined): Event[] => [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'pale', reason: 'label' }),
  eventBuilders['step.scheduled']({ ...ref, stepId: 'map', deadlineAt }),
  eventBuilders['step.started']({
    ...ref,
    stepId: 'map',
    session: { id: sessionId, agent: 'claude_sub', worktree: join('/work', 'map-1') },
    worktree: {
      repo: 'acme/api',
      path: join('/work', 'map-1'),
      branch: 'foedrum/12-1/map/1',
      commit: batchStart,
    },
  }),
  eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
  eventBuilders['step.started']({
    ...ref,
    session: { id: sessionId, agent: 'claude_sub', worktree: worktree.path },
    worktree,
  }),
  eventBuilders['effect.applied']({
    key: effectKey.encode(baseMergeKey(ref)),
    result: { base: mergedBase, merged: mergeCommit },
  }),
  eventBuilders['step.finished']({ ...ref, ...(tip === undefined ? {} : { tip }) }),
];

/** The testChanged input the rebuild of implement#1 makes, git saying no commit is on the line to a head. */
const rebuiltLine = async (tip: string | undefined): Promise<string | undefined> => {
  const loaded = loadRecipes({
    recipes: [
      {
        path: 'recipes/pale.jsonc',
        text: recipeText(
          'pale',
          [brewerStep('implement', 'cellarman'), { action: 'openPullRequest' }],
          { testFirst: false },
        ),
      },
    ],
    brewers: [
      writerFile('cellarman', {
        inputs: [
          { name: 'order', from: 'order' },
          { name: 'testChanged', from: 'test-changed' },
        ],
      }),
    ],
  });
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  const all = finishedAttempt(tip);
  const plans = createAttemptPlans({
    state: () => fold(all),
    brewers: loaded.brewers,
    models: claudeModels({ standard: 'claude-sonnet-5-5' }),
    repoTools: () => [],
    repoChecks: () => checks,
    clone: (repo) => join('/clones', repo),
    git: async (_cwd, args) => ({ code: args[0] === 'merge-base' ? 1 : 0, stdout: '', stderr: '' }),
    sandbox: false,
    workRoot: '/root',
    env: { base: {}, forced: {} },
    platform: 'linux',
    orderText: async () => 'Add a --json flag.',
    orderComments: async () => [],
    files: { read: () => ({ kind: 'missing' }), makeFolder: () => {} },
  });
  const rebuilt = await plans.rebuildInputs(ref);
  return rebuilt.find(({ name }) => name === 'testChanged')?.text;
};

describe('createAttemptPlans: the testChanged line of a rebuilt attempt (#1957)', () => {
  it('starts from the base its own start merge brought in when it ended with no tip', async () => {
    assert.equal(
      await rebuiltLine(undefined),
      `node scripts/test-changed.ts --base ${mergedBase} --merged ${mergedBase}`,
    );
  });

  it("starts from the merges on the line to the tip it ended at, not from its own start merge's base", async () => {
    // Git says the merge commit is no ancestor of the tip, so only the batch's start is left.
    assert.equal(
      await rebuiltLine(endTip),
      `node scripts/test-changed.ts --base ${batchStart} --merged ${batchStart}`,
    );
  });
});
