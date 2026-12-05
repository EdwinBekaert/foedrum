// The merge of the base before a batch's last check, the driver's side (ADR 0164): a batch brewed
// through openDriver on fake worktrees, whose green attempt gets the base merged into its worktree
// before its brewer runs, and whose pull request is pushed from what green checked. No process
// starts (ADR 0021): git's own answers to the merge are tested in base-merge-git.test.ts.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { baseMergeKey, type WorktreeMerge } from '../../src/engine/base-merge.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { openDriver } from '../../src/engine/driver.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import type { State } from '../../src/engine/fold.ts';
import { type PullRequestHost, pullRequestActions } from '../../src/engine/pull-request-actions.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { AttemptWorktrees } from '../../src/workspace/attempt-worktrees-git.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { behave, fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { FAKE_COMMIT, fakeWorktreeMerge, fakeWorktrees } from '../helpers/fake-worktrees.ts';

const recipes = fakeRecipes({
  nip: fakeRecipe({
    steps: ['implement', 'green', 'open-pull-request'],
    actions: { 'open-pull-request': 'openPullRequest' },
    merges: ['green'],
    // A failure on the pull request goes back to implement (ADR 0219, ADR 0226).
    routes: { 'open-pull-request': { pull_request: 'implement' } },
    pullRequests: [],
  }),
});
const bottle = 'foedrum/acme.brewery/12-1/acme.app';
const url = 'https://github.com/acme/app/pull/1';
// The base's tip as fakeBranchPush fetches it, and the merge commit fakeWorktreeMerge makes.
const BASE = 'b'.repeat(40);
const MERGED = 'c'.repeat(40);
const green = { batchId: '12-1', stepId: 'green', attempt: 1 };

describe('the merge of the base before green, through openDriver on fake worktrees (ADR 0164)', () => {
  let store: EventStore;
  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
  });
  afterEach(() => store.close());

  /**
   * Brews batch 12-1 of Nip to the end of one tick, the base `moved` or not, its merge conflicting
   * or not: what happened, in order, and the state it ended in.
   */
  const brew = async ({ moved = true, conflicts = false } = {}) => {
    const clock = () => new Date('2026-10-23T12:00:00.000Z');
    const happened: string[] = [];
    // The folder of each attempt worktree, by its step, and by its branch.
    const pathOf = new Map<string, string>();
    const fake = fakeWorktrees();
    const manager: AttemptWorktrees = {
      ...fake,
      create: async (ref, base) => {
        const made = await fake.create(ref, base);
        pathOf.set(ref.stepId, made.path);
        pathOf.set(`refs/heads/${made.branch}`, made.path);
        return made;
      },
    };
    const merges = fakeWorktreeMerge(MERGED);
    const worktree: WorktreeMerge = {
      ...merges,
      merge: async (path, commit, message, signal, keep) => {
        happened.push(`merge ${commit} into ${path}`);
        if (conflicts) return { kind: 'conflicts', files: ['readme.txt'] };
        return merges.merge(path, commit, message, signal, keep);
      },
    };
    const push = fakeBranchPush({
      // A branch is at its worktree's HEAD, as git has it.
      commit: async (revision) => {
        const path = pathOf.get(revision);
        assert.ok(path !== undefined, `no worktree is on ${revision}`);
        return merges.head(path);
      },
      // A base that did not move is in every commit already; none of the batch's is in the base.
      isAncestor: async (commit, of) => commit === of || (!moved && commit === BASE),
      push: async (commit, branch) => {
        happened.push(`push ${commit} to ${branch}`);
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
      if (ref.stepId === 'green') happened.push(`green in ${pathOf.get('green')}`);
      return behave.succeed();
    });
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
        { repo: 'acme/app', base: 'origin/main', manager, merge: { base: 'main', push, worktree } },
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
      return { state: driver.state(), happened, greenPath: pathOf.get('green') };
    } finally {
      driver.close();
    }
  };
  const merged = (state: State) => state.effects.get(effectKey.encode(baseMergeKey(green)));

  it("merges a base that moved into green's worktree before green runs, and pushes the merge green checked", async () => {
    const { state, happened, greenPath } = await brew();
    assert.deepEqual(happened, [
      `merge ${BASE} into ${greenPath}`,
      `green in ${greenPath}`,
      `push ${MERGED} to ${bottle}`,
    ]);
    assert.deepEqual(merged(state), { base: BASE, merged: MERGED });
    assert.deepEqual(state.batches.get('12-1')?.lane, { kind: 'on_tap', pullRequests: [url] });
  });

  it('merges nothing when the base did not move, and pushes the commit green checked', async () => {
    const { state, happened, greenPath } = await brew({ moved: false });
    assert.deepEqual(happened, [`green in ${greenPath}`, `push ${FAKE_COMMIT} to ${bottle}`]);
    assert.deepEqual(merged(state), { base: BASE });
    assert.deepEqual(state.batches.get('12-1')?.lane, { kind: 'on_tap', pullRequests: [url] });
  });

  it('runs no green and pushes nothing when the merge conflicts, and the batch goes Stuck naming the files', async () => {
    const { state, happened, greenPath } = await brew({ conflicts: true });
    assert.deepEqual(happened, [`merge ${BASE} into ${greenPath}`]);
    const lane = state.batches.get('12-1')?.lane;
    assert.ok(lane?.kind === 'stuck');
    assert.deepEqual(lane.reason, {
      kind: 'blocked',
      stepId: 'green',
      blockerKind: 'divergence',
      summary: 'conflicts with main in readme.txt',
    });
  });
});
