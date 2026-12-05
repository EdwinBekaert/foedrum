// The openPullRequest push, the driver's side (ADR 0071): a batch brewed through openDriver on fake
// worktrees and a fake branch push, whose task tree is scanned (ADR 0079), pushed to the bottle
// branch and opened as a pull request, or stopped. No process starts (ADR 0021): git's own answers
// to the push are tested in branch-push-recorded-git.test.ts.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import {
  type BranchPush,
  type FoundPullRequest,
  type PullRequestHost,
  type PullRequestRequest,
  pullRequestActions,
} from '../../src/engine/pull-request-actions.ts';
import { PUSH_REFUSED_QUESTION } from '../../src/engine/push-refused.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { refusedLines } from '../../src/engine/status-comment.ts';
import { PushResult } from '../../src/schemas/store.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { behave, fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { FAKE_COMMIT, fakeWorktrees } from '../helpers/fake-worktrees.ts';

const recipes = fakeRecipes({
  ale: fakeRecipe({
    steps: ['plan', 'open-pull-request'],
    actions: { 'open-pull-request': 'openPullRequest' },
    pullRequests: [],
  }),
});
const bottle = 'foedrum/acme.brewery/12-1/acme.app';
const url = 'https://github.com/acme/app/pull/1';
// A tip of the bottle branch the batch's history does not hold.
const OTHER = 'd'.repeat(40);
const token = { commit: FAKE_COMMIT, place: 'plan.txt', line: 1, kind: 'GitHub token' };

describe('the openPullRequest push, through openDriver on fakes (ADR 0071)', () => {
  let store: EventStore;
  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
  });
  afterEach(() => store.close());

  /**
   * Brews batch 12-1 of the ale recipe to the end of one tick on a branch push made of `overrides`;
   * then, when `allow` is given, answers allow with it to a refused push and ticks once more (ADR
   * 0420). The code host already holds the pull requests `existing` from the bottle branch. What
   * the push sent and scanned, in order, the pull requests asked for, and the state.
   */
  const brew = async (
    overrides: Partial<BranchPush> = {},
    { allow, existing = [] }: { allow?: string; existing?: FoundPullRequest[] } = {},
  ) => {
    const clock = () => new Date('2026-10-18T12:00:00.000Z');
    const happened: string[] = [];
    const push = fakeBranchPush({
      secretScan: async (from, commit) => {
        happened.push(`scan ${from}..${commit}`);
        return [];
      },
      push: async (commit, branch) => {
        happened.push(`push ${commit} to ${branch}`);
      },
      replace: async (commit, branch, expected) => {
        happened.push(`replace ${expected} with ${commit} on ${branch}`);
      },
      ...overrides,
    });
    const requests: PullRequestRequest[] = [];
    const host: PullRequestHost = {
      find: async () => existing,
      open: async (_repo, request) => {
        requests.push(request);
        return url;
      },
      body: async () => assert.fail('the first round renders no body again'),
      update: async () => assert.fail('the first round renders no body again'),
    };
    const driver = await openDriver({
      store,
      runner: fakeBrewerRunner({ plan: [behave.succeed()] }),
      recipes,
      clock,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      worktrees: [{ repo: 'acme/app', base: 'origin/main', manager: fakeWorktrees() }],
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
      const route = { kind: 'route', batchId: '12-1', recipe: 'ale', reason: 'label' } as const;
      intake.issue({ ...route, source: 'label' }, clock());
      await driver.tick();
      if (allow !== undefined) {
        const answer = { q: PUSH_REFUSED_QUESTION, answer: 'allow' };
        const command = { kind: 'answer', batchId: '12-1', answers: [answer], why: allow } as const;
        const answered = intake.issue({ ...command, by: 'ada', via: 'terminal' }, clock());
        assert.equal(answered.kind, 'accepted', JSON.stringify(answered));
        await driver.tick();
      }
      return { state: driver.state(), happened, requests };
    } finally {
      driver.close();
    }
  };
  const BASE = 'b'.repeat(40);

  it("scans the plan's commit from the base, pushes it to the bottle branch alone and opens the pull request from it", async () => {
    const { state, happened, requests } = await brew();
    assert.deepEqual(happened, [
      `scan ${BASE}..${FAKE_COMMIT}`,
      `push ${FAKE_COMMIT} to ${bottle}`,
    ]);
    assert.deepEqual(
      requests.map(({ head, base, title }) => ({ head, base, title })),
      [{ head: bottle, base: 'main', title: 'Add a plan' }],
    );
    assert.deepEqual(state.batches.get('12-1')?.lane, { kind: 'on_tap', pullRequests: [url] });
  });

  it('leaves a bottle branch with an open pull request as it is, and stops the batch Stuck naming the branch (ADR 0507)', async () => {
    const open = { url: 'https://github.com/acme/app/pull/8', open: true, commit: OTHER };
    const { state, happened, requests } = await brew(
      { remoteTip: async () => OTHER },
      { existing: [open] },
    );
    assert.deepEqual(happened, []);
    assert.deepEqual(requests, []);
    const lane = state.batches.get('12-1')?.lane;
    assert.ok(lane?.kind === 'stuck' && lane.reason.kind === 'blocked', JSON.stringify(lane));
    assert.match(lane.reason.summary, new RegExp(bottle));
  });

  it('pushes nothing for a plan the base already holds, and fails the step for good (ADR 0090)', async () => {
    const { state, happened, requests } = await brew({ isAncestor: async () => true });
    assert.deepEqual(happened, []);
    assert.deepEqual(requests, []);
    const attempt = state.batches.get('12-1')?.steps.get('open-pull-request')?.attempts.get(1);
    assert.deepEqual(attempt?.phase === 'finished' && attempt.outcome, {
      kind: 'failed',
      retryable: false,
      reason: 'batch 12-1 has no commits beyond main to open a pull request with',
    });
  });

  describe('the secret scan before the push (ADR 0079, ADR 0418, ADR 0420)', () => {
    const refusing = (happened: string[]): Partial<BranchPush> => ({
      secretScan: async (from, commit) => {
        happened.push(`scan ${from}..${commit}`);
        return [token];
      },
    });

    it('pushes nothing the scan refuses, and stops the batch Stuck as push_refused with each finding and its line', async () => {
      const scans: string[] = [];
      const { state, happened, requests } = await brew(refusing(scans));
      assert.deepEqual(scans, [`scan ${BASE}..${FAKE_COMMIT}`]);
      assert.deepEqual(happened, []);
      assert.deepEqual(requests, []);
      const lane = state.batches.get('12-1')?.lane;
      assert.ok(
        lane?.kind === 'stuck' && lane.reason.kind === 'push_refused',
        JSON.stringify(lane),
      );
      assert.deepEqual(refusedLines(lane.reason), [
        `GitHub token on line 1 of ${FAKE_COMMIT.slice(0, 8)} in plan.txt`,
      ]);
    });

    it('pushes the refused commit a person allowed without scanning it again, and opens the pull request (ADR 0420)', async () => {
      const scans: string[] = [];
      const { state, happened, requests } = await brew(refusing(scans), {
        allow: 'a fake token built in a test fixture',
      });
      assert.deepEqual(scans, [`scan ${BASE}..${FAKE_COMMIT}`]);
      assert.deepEqual(happened, [`push ${FAKE_COMMIT} to ${bottle}`]);
      assert.equal(requests.length, 1);
      assert.deepEqual(state.batches.get('12-1')?.lane, { kind: 'on_tap', pullRequests: [url] });
      const allowed = store
        .eventsAfter(0)
        .map(({ event }) => event)
        .find((event) => event.type === 'push.allowed');
      assert.equal(allowed?.type === 'push.allowed' ? allowed.commit : undefined, FAKE_COMMIT);
      // The push a person allowed records its result under a key of its own.
      const pushed = store.findEffect({ batchId: '12-1', effect: 'push.allowed' });
      assert.equal(PushResult.parse(pushed?.result).commit, FAKE_COMMIT);
    });
  });
});
