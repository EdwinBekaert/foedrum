// The inputs a rebuild cannot make as they were (`rebuildInputs` of createAttemptPlans, ADR 1192g,
// ADR 1797c): it leaves out an input the batch has no state for, whether or not the original recorded
// reading it, so a brewer that declares a release input is rebuilt for an attempt of a batch that had
// no release, and the digests of what it made tell a proof's list what is missing.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { attemptReadEvent, eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const workRoot = join('/root');
const sessionId = ['0f8fad5b', 'd9cb', '469f', 'a165', '70867728950e'].join('-');
const body = 'Add a --json flag.';
const deadlineAt = '2026-10-17T13:00:00.000Z';
const digest = 'd'.repeat(64);

// The brewer asks for the order and the release notes of the sub-order's wait.
const loaded = loadRecipes({
  recipes: [
    {
      path: 'recipes/pale.jsonc',
      text: recipeText('pale', [brewerStep('implement', 'cellarman')]),
    },
  ],
  brewers: [
    {
      path: 'brewers/cellarman.md',
      text: brewerText('cellarman', {
        inputs: [
          { name: 'order', from: 'order' },
          { name: 'notes', from: 'release' },
        ],
      }),
    },
  ],
});
assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));

const ref = { batchId: '12-1', stepId: 'implement', attempt: 1 };
const path = join('/work', 'implement-1');

/** implement#1 of batch 12-1 finished; `reads` are the names it recorded reading, none when it recorded no reads. */
const finished = (reads: readonly string[] | undefined): Event[] => [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'pale', reason: 'label' }),
  eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
  eventBuilders['step.started']({
    ...ref,
    session: { id: sessionId, agent: 'claude_sub', worktree: path },
    worktree: {
      repo: 'acme/api',
      path,
      branch: 'foedrum/12-1/implement/1',
      commit: 'c'.repeat(40),
    },
  }),
  ...(reads === undefined
    ? []
    : [
        attemptReadEvent({
          ...ref,
          inputs: reads.map((name) => ({ name, digest })),
        }),
      ]),
  eventBuilders['step.finished']({ ...ref, outcome: { kind: 'succeeded', output: null } }),
];

const rebuild = (reads: readonly string[] | undefined) =>
  createAttemptPlans({
    state: () => fold(finished(reads)),
    brewers: loaded.brewers,
    models: claudeModels({ standard: 'claude-sonnet-5-5' }),
    repoTools: () => [],
    clone: (repo) => join('/clones', repo),
    sandbox: false,
    workRoot,
    env: { base: {}, forced: {} },
    platform: 'linux',
    orderText: async () => body,
    orderComments: async () => [],
    files: { read: () => ({ kind: 'missing' }), makeFolder: () => {} },
    random: () => Buffer.alloc(16, 1),
  }).rebuildInputs(ref);

describe('createAttemptPlans: rebuildInputs refuses an input only when the original read it (ADR 1192g)', () => {
  it('rebuilds an attempt that recorded reading the order alone, though its brewer declares a release input', async () => {
    const inputs = await rebuild(['order']);
    assert.deepEqual(
      inputs.map(({ name, text }) => [name, text]),
      [['order', body]],
    );
  });

  it('leaves out the release input an attempt recorded reading, which its batch holds none of (ADR 1797c)', async () => {
    const inputs = await rebuild(['order', 'notes']);
    assert.deepEqual(
      inputs.map(({ name, text }) => [name, text]),
      [['order', body]],
    );
  });

  it('rebuilds an attempt that recorded no reads at all as a fresh one reads, leaving out the release its batch has none of', async () => {
    const inputs = await rebuild(undefined);
    assert.deepEqual(
      inputs.map(({ name, text }) => [name, text]),
      [['order', body]],
    );
  });
});
