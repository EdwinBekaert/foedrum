// The driver's side of the Blender step (#1402, ADR 1402), through openDriver on fake worktrees: a
// conflict at green's base merge goes to the step that runs only when sent, whose brewer concludes
// the merge the driver kept for it; the driver measures whether that merge left the batch's own
// change the same, in the output of the attempt. The steps after green are passed over only when
// they already checked the batch's tree (decide-blend.test.ts), never at a first conflict at green,
// where they have not run. No process starts (ADR 0021): git's own diff is tested in
// base-merge-git.test.ts.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { PendingMerge, WorktreeMerge } from '../../src/engine/base-merge.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { ownChangeOf } from '../../src/engine/own-change.ts';
import { type PullRequestHost, pullRequestActions } from '../../src/engine/pull-request-actions.ts';
import { ONLY_WHEN_SENT } from '../../src/engine/recipes.ts';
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
  nip: fakeRecipe({
    steps: ['implement', 'blend', 'green', 'taste', OPEN],
    actions: { [OPEN]: 'openPullRequest' },
    merges: ['green'],
    skips: { blend: ONLY_WHEN_SENT },
    routes: { green: { conflict: 'blend' }, [OPEN]: { pull_request: 'implement' } },
    pullRequests: [],
  }),
});
const url = 'https://github.com/acme/app/pull/1';
const BASE = 'b'.repeat(40);
const MERGED = 'c'.repeat(40);
const files: KeptFile[] = [{ path: 'src/a.ts', status: 'both modified' }];

/** A diff of src/a.ts that adds `lines`, as git prints it, with the hunk at line `at`. */
const diffAdding = (lines: readonly string[], at = 10): string =>
  [
    'diff --git a/src/a.ts b/src/a.ts',
    'index 1111111..2222222 100644',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    `@@ -${at},1 +${at},${1 + lines.length} @@`,
    ' keep();',
    ...lines.map((line) => `+${line}`),
    '',
  ].join('\n');

describe('the Blender step through openDriver on fake worktrees (#1402)', () => {
  let store: EventStore;
  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
  });
  afterEach(() => store.close());

  /**
   * Brews batch 12-1 to the end of one tick: green's merge conflicts, the Blender concludes the
   * merge the driver kept for it, and `diff` reads the batch's change before the merge (the
   * worktree's start) and after it (its HEAD); with none, the worktree reads no diff.
   */
  const brew = async (diff?: WorktreeMerge['diff']) => {
    const happened: string[] = [];
    let head = FAKE_COMMIT;
    let pending: PendingMerge | undefined;
    let merges = 0;
    const worktree: WorktreeMerge = {
      head: async () => head,
      parents: async (_path, commit) => (commit === MERGED ? [FAKE_COMMIT, BASE] : []),
      abort: async () => {
        pending = undefined;
      },
      pending: async () => pending,
      // Green's own merge conflicts and is aborted; the Blender's start merge is kept for it.
      merge: async (_path, commit) => {
        merges += 1;
        if (merges === 1) return { kind: 'conflicts', files: ['src/a.ts'] };
        pending = { tip: commit, files };
        return { kind: 'kept', files };
      },
      ...(diff === undefined ? {} : { diff }),
    };
    const push = fakeBranchPush({
      commit: async () => head,
      isAncestor: async (commit, of) => commit === of || (commit === BASE && of === MERGED),
      push: async (commit) => {
        happened.push(`push ${commit}`);
      },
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
      happened.push(`${ref.stepId}#${ref.attempt}`);
      if (ref.stepId === 'blend') {
        // The brewer resolved the file and committed the merge.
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
      const route = { kind: 'route', batchId: '12-1', recipe: 'nip', reason: 'label' } as const;
      intake.issue({ ...route, source: 'label' }, clock());
      await driver.tick();
      const attempt = driver.state().batches.get('12-1')?.steps.get('blend')?.attempts.get(1);
      const output = attempt?.phase === 'finished' ? attempt.outcome : undefined;
      return {
        happened,
        output: output?.kind === 'succeeded' ? output.output : undefined,
        lane: driver.state().batches.get('12-1')?.lane,
      };
    } finally {
      driver.close();
    }
  };

  const same = async () => {
    // main added a line above the batch's hunk: its position and its blob moved, its lines did not.
    const before = diffAdding(['own();'], 10);
    const after = diffAdding(['own();'], 42);
    return brew(async (_path, _base, to) => (to === MERGED ? after : before));
  };

  it("records the merge as the same in the Blender's output, and runs the steps after green that never ran", async () => {
    const { happened, output, lane } = await same();
    assert.equal(ownChangeOf(output), 'same');
    assert.deepEqual(happened, ['implement#1', 'blend#1', 'green#2', 'taste#1', `push ${MERGED}`]);
    assert.deepEqual(lane, { kind: 'on_tap', pullRequests: [url] });
  });

  it("records the merge as differing when it changed the batch's own lines; the steps after green still run, as at any first conflict", async () => {
    const before = diffAdding(['own();']);
    const after = diffAdding(['own();', 'blended();']);
    const { happened, output } = await brew(async (_path, _base, to) =>
      to === MERGED ? after : before,
    );
    assert.equal(ownChangeOf(output), 'differs');
    assert.deepEqual(happened, ['implement#1', 'blend#1', 'green#2', 'taste#1', `push ${MERGED}`]);
  });

  it('reads the diff against the base tip the merge brought in, before at the start and after at HEAD', async () => {
    const asked: string[] = [];
    await brew(async (_path, base, to) => {
      asked.push(`${base}...${to}`);
      return '';
    });
    assert.deepEqual(asked, [`${BASE}...${FAKE_COMMIT}`, `${BASE}...${MERGED}`]);
  });

  it('records nothing of a merge it read no diff of; the steps after green still run, as at any first conflict', async () => {
    const { happened, output } = await brew();
    assert.equal(ownChangeOf(output), undefined);
    assert.deepEqual(happened, ['implement#1', 'blend#1', 'green#2', 'taste#1', `push ${MERGED}`]);
  });

  it('records nothing of a merge git could not diff; the steps after green still run, as at any first conflict', async () => {
    const { happened, output } = await brew(async () => {
      throw new Error('git diff failed: no such commit');
    });
    assert.equal(ownChangeOf(output), undefined);
    assert.deepEqual(happened, ['implement#1', 'blend#1', 'green#2', 'taste#1', `push ${MERGED}`]);
  });
});
