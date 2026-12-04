// The pull request a claimed order's sub-order opens says which claimed issue it is part of only
// where everyone who reads that pull request can read the claimed issue's repository (ADR 0545, ADR
// 0300): the action gives the line the pull request's own repository and the driver's visibility, so
// a public pull request never names a private claimed issue. A fake push and a fake code host, no
// network (ADR 0021).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { pullRequestActions } from '../../src/engine/pull-request-actions.ts';
import type { Visibility } from '../../src/engine/sibling-pull-requests.ts';
import type { Event } from '../../src/schemas/events.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';

const routeBy = '2026-12-31T00:00:00.000Z';
const at = '2026-10-15T12:00:00.000Z';
const claimed = 'acme/web';
const lib = 'acme/lib';
const open = effectKey.encode({ batchId: '12-1', effect: 'pull_request' });

// Batch web-3 brews acme/web#3, whose order is the Brewery issue 20, split into #12 of acme/lib,
// which batch 12-1 brews: its implement step succeeded and its open-pull-request step started.
const events: Event[] = [
  { type: 'batch.ordered', batchId: 'web-3', order: { issue: 3, repo: claimed }, routeBy },
  {
    type: 'effect.applied',
    key: effectKey.encode({ batchId: 'web-3', effect: 'order.issue' }),
    result: 20,
  },
  {
    type: 'order.decomposed',
    batchId: 'web-3',
    subOrders: [{ issue: 12, repo: lib }],
    dependencies: [],
  },
  { type: 'batch.ordered', batchId: '12-1', order: { issue: 12 }, parentBatchId: 'web-3', routeBy },
  { type: 'batch.recipe_chosen', batchId: '12-1', recipe: 'ale', reason: 'label', source: 'label' },
  {
    type: 'step.scheduled',
    batchId: '12-1',
    stepId: 'implement',
    attempt: 1,
    deadlineAt: '2026-10-15T13:00:00.000Z',
  },
  {
    type: 'step.started',
    at,
    batchId: '12-1',
    stepId: 'implement',
    attempt: 1,
    worktree: {
      repo: lib,
      path: '/work/acme.lib/12-1/implement/1',
      branch: 'foedrum/12-1/implement/1',
      commit: 'd'.repeat(40),
    },
  },
  {
    type: 'step.finished',
    at,
    batchId: '12-1',
    stepId: 'implement',
    attempt: 1,
    outcome: {
      kind: 'succeeded',
      output: { status: 'done', summary: 'Added --json', assumptions: [] },
    },
  },
  {
    type: 'step.scheduled',
    batchId: '12-1',
    stepId: 'open-pull-request',
    attempt: 1,
    deadlineAt: '2026-10-15T14:00:00.000Z',
  },
  { type: 'step.started', at, batchId: '12-1', stepId: 'open-pull-request', attempt: 1 },
];

/** The body of the pull request batch 12-1 opens, where `lib` and the claimed repository read so. */
const bodyOpened = async (readers: Visibility, target: Visibility): Promise<string> => {
  const bodies: string[] = [];
  const actions = pullRequestActions({
    brewery: 'acme/brewery',
    repositories: [{ repo: lib, base: 'main', push: fakeBranchPush() }],
    host: {
      find: async () => [],
      open: async (_repo, request) => {
        bodies.push(request.body);
        return 'https://github.com/acme/lib/pull/9';
      },
      body: async () => assert.fail('the pull request was read back'),
      update: async () => assert.fail('the pull request was updated'),
    },
    orderTitle: async () => 'Add a --json flag',
    visibility: (repo) => (repo === lib ? readers : target),
  });
  actions.due(fold(events), { batchId: '12-1', stepId: 'open-pull-request', attempt: 1 });
  await actions.target.apply(open);
  return bodies[0] ?? assert.fail('no pull request was opened');
};

describe("a claimed order's sub-order's pull request names the claimed issue by who reads it (ADR 0300)", () => {
  it('says it is part of the claimed issue where every reader can read its repository', async () => {
    for (const [readers, target] of [
      ['public', 'public'],
      ['private', 'private'],
      ['private', 'public'],
    ] as const) {
      assert.match(await bodyOpened(readers, target), /\bpart of acme\/web#3\b/i, `${readers}`);
    }
  });

  it("says nothing of a claimed issue in a repository its pull request's readers cannot read", async () => {
    for (const [readers, target] of [
      ['public', 'private'],
      ['public', 'internal'],
      ['internal', 'private'],
    ] as const) {
      const body = await bodyOpened(readers, target);
      assert.match(body, /\nBrewed by Foedrum with the recipe ale\.\n/);
      assert.doesNotMatch(body, /part of/i);
      assert.doesNotMatch(body, /acme\/web/);
    }
  });
});
