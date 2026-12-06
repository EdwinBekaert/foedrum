// A conflict that goes to the fix step, in a recipe without a Blender (#1402, ADR 1402): the fix
// step concludes the merge as before, and the driver measures nothing of it, since only a step that
// runs only when sent has its merge measured.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { PendingMerge, WorktreeMerge } from '../../src/engine/base-merge.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { ownChangeOf } from '../../src/engine/own-change.ts';
import { type PullRequestHost, pullRequestActions } from '../../src/engine/pull-request-actions.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { KeptFile } from '../../src/schemas/store.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { behave, fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { FAKE_COMMIT, fakeWorktrees } from '../helpers/fake-worktrees.ts';

const OPEN = 'open-pull-request';
const recipes = fakeRecipes({
  pint: fakeRecipe({
    steps: ['implement', 'green', 'taste', OPEN],
    actions: { [OPEN]: 'openPullRequest' },
    merges: ['green'],
    routes: { green: { failed: 'implement' }, [OPEN]: { pull_request: 'implement' } },
    pullRequests: [],
  }),
});
const url = 'https://github.com/acme/app/pull/1';
const BASE = 'b'.repeat(40);
const MERGED = 'c'.repeat(40);
const files: KeptFile[] = [{ path: 'src/a.ts', status: 'both modified' }];
const diff = [
  'diff --git a/src/a.ts b/src/a.ts',
  'index 1111111..2222222 100644',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -10,1 +10,2 @@',
  ' keep();',
  '+own();',
  '',
].join('\n');

describe('a conflict at green, sent to the fix step of a recipe without a Blender (#1402)', () => {
  let store: EventStore;
  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
  });
  afterEach(() => store.close());

  it('leaves the measure of the merge out of the fix step output, though a diff could be read', async () => {
    let head = FAKE_COMMIT;
    let pending: PendingMerge | undefined;
    let merges = 0;
    const read: string[] = [];
    const worktree: WorktreeMerge = {
      head: async () => head,
      parents: async (_path, commit) => (commit === MERGED ? [FAKE_COMMIT, BASE] : []),
      abort: async () => {
        pending = undefined;
      },
      pending: async () => pending,
      // Green's own merge conflicts and is aborted; the fix step's start merge is kept for it.
      merge: async (_path, commit) => {
        merges += 1;
        if (merges === 1) return { kind: 'conflicts', files: ['src/a.ts'] };
        pending = { tip: commit, files };
        return { kind: 'kept', files };
      },
      diff: async (_path, _base, to) => {
        read.push(to);
        return diff;
      },
    };
    const push = fakeBranchPush({
      commit: async () => head,
      isAncestor: async (commit, of) => commit === of || (commit === BASE && of === MERGED),
      push: async () => undefined,
    });
    let body: string | undefined;
    const host: PullRequestHost = {
      find: async () => [],
      open: async (_repo, request) => {
        body = request.body;
        return url;
      },
      body: async () => body ?? assert.fail('no pull request was opened'),
      update: async (_url, text) => {
        body = text;
      },
    };
    const runner = fakeBrewerRunner(({ ref }) => {
      if (ref.stepId === 'implement' && ref.attempt === 2) {
        pending = undefined;
        head = MERGED;
      }
      return behave.succeed();
    });
    const clock = () => new Date('2026-10-23T12:00:00.000Z');
    const driver = await openDriver({
      store,
      runner,
      recipes,
      clock,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      brews: () => false,
      worktrees: [
        {
          repo: 'acme/app',
          base: 'origin/main',
          manager: fakeWorktrees(),
          merge: { base: 'main', push, worktree },
        },
      ],
      actions: pullRequestActions({
        brewery: 'acme/brewery',
        repositories: [{ repo: 'acme/app', base: 'main', push }],
        host,
        orderTitle: async () => 'Add a plan',
        visibility: () => 'public',
      }),
    });
    try {
      const intake = createCommandLog({ store, recipes });
      intake.issue({ kind: 'order', batchId: '12-1', order: { issue: 12 } }, clock());
      const route = { kind: 'route', batchId: '12-1', recipe: 'pint', reason: 'label' } as const;
      intake.issue({ ...route, source: 'label' }, clock());
      await driver.tick();
      const fix = driver.state().batches.get('12-1')?.steps.get('implement')?.attempts.get(2);
      assert.ok(fix?.phase === 'finished' && fix.outcome.kind === 'succeeded', 'the fix step ran');
      assert.equal(ownChangeOf(fix.outcome.output), undefined);
      assert.deepEqual(read, []);
    } finally {
      driver.close();
    }
  });
});
