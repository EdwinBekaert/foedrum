// A fix round that needs what main has gained since its batch started (#2124): the brewer that ends
// blocked on findings says so with `needsBase` in its out doc, and the round its findings go to
// merges the base at its start, on top of the blocked round's commits. In-memory store, a runner
// the test ends by hand, and fakes of the worktree manager and the merge that record what the
// driver asks of them.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type AttemptRef, attemptKey } from '../../src/engine/attempt-key.ts';
import { type BaseMerge, baseMergeKey } from '../../src/engine/base-merge.ts';
import {
  type AttemptEnd,
  type AttemptStart,
  type BrewerRunner,
  settleAttempt,
} from '../../src/engine/brewer-runner.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { type Driver, openDriver } from '../../src/engine/driver.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { PullRequestOutDoc } from '../../src/schemas/out-doc.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { outDoc } from '../helpers/fake-brewer-runner.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { FAKE_COMMIT, fakeWorktrees } from '../helpers/fake-worktrees.ts';

const t0 = new Date('2026-12-22T12:00:00.000Z');
const BASE = 'b'.repeat(40);
const MERGED = 'c'.repeat(40);
/** The tip the Cellarman's blocked round recorded. */
const BLOCKED_TIP = 'e'.repeat(40);
const ref = (stepId: string, attempt = 1): AttemptRef => ({ batchId: 'b1', stepId, attempt });
const pathOf = (stepId: string, attempt: number) =>
  join('work', 'acme.app', 'attempts', 'b1', stepId, String(attempt));
const mergeCall = (stepId: string, attempt: number) =>
  `merge ${BASE} into ${pathOf(stepId, attempt)}: Merge main before ${stepId}, kept`;

// A test-first Nip: a blocked Cellarman goes back to the Gauger, and green merges the base last.
const recipes = fakeRecipes({
  nip: fakeRecipe({
    steps: ['gauge', 'red', 'implement', 'green', 'open'],
    actions: { open: 'openPullRequest' },
    merges: ['green'],
    proven: 'gauge',
    routes: {
      red: { failed: 'gauge' },
      implement: { findings: 'gauge' },
      green: { failed: 'implement' },
    },
    maxRounds: 1,
    pullRequests: [],
  }),
});

const succeeded: Ending = {
  kind: 'succeeded',
  output: { status: 'done', summary: 'Done', assumptions: [] },
};

/** How the runner settles a Cellarman's out doc that is blocked on findings, with `more` keys. */
const blocked = (more: Record<string, unknown> = {}): Ending =>
  settleAttempt(
    {
      exit: { kind: 'exited', code: 0 },
      outDoc: outDoc({
        status: 'blocked',
        summary: 'The older test is wrong',
        blockerKind: 'findings',
        ...more,
      }),
      denials: 0,
      deniedTools: [],
      turns: 12,
      commits: { kind: 'counted', count: 1 },
    },
    { outDoc: { file: 'implement.md', schema: PullRequestOutDoc }, commitsSince: FAKE_COMMIT },
  );

/** Attempts that run until the test ends them. */
const handRunner = () => {
  const running = new Map<string, (end: AttemptEnd) => void>();
  const started: AttemptRef[] = [];
  const runner: BrewerRunner = {
    start: ({ ref: attempt }: AttemptStart) => {
      started.push(attempt);
      const key = attemptKey.encode(attempt);
      return {
        ended: new Promise<AttemptEnd>((resolve) => running.set(key, resolve)),
        stop: () => {},
      };
    },
    progress: () => undefined,
  };
  const end = (attempt: AttemptRef, ending: Ending): void => {
    const resolve = running.get(attemptKey.encode(attempt));
    assert.ok(resolve, `${attemptKey.encode(attempt)} runs`);
    resolve({ ending });
  };
  return { runner, started, end };
};

/**
 * A base that gained a commit since the batch started: each worktree is at the blocked tip until it
 * merges the base.
 */
const fakeMerge = () => {
  const calls: string[] = [];
  const heads = new Map<string, string>();
  const merge: BaseMerge = {
    base: 'main',
    push: {
      baseTip: async () => BASE,
      isAncestor: async (commit, of) => commit === of,
    },
    worktree: {
      head: async (path) => heads.get(path) ?? BLOCKED_TIP,
      parents: async () => [],
      abort: async () => {},
      pending: async () => undefined,
      dirty: async () => false,
      merge: async (path, commit, message, _signal, keep) => {
        calls.push(`merge ${commit} into ${path}: ${message}${keep === true ? ', kept' : ''}`);
        heads.set(path, MERGED);
        return { kind: 'merged', commit: MERGED };
      },
    },
  };
  return { merge, calls };
};

describe('openDriver: a fix round that needs what main has gained (#2124)', () => {
  let store: EventStore;
  let intake: CommandLog;
  const drivers: Driver[] = [];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    intake = createCommandLog({ store, recipes });
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
  });

  /** Brews batch b1 until the Cellarman's attempt ends as `ending` and the batch goes back. */
  const sentBack = async (ending: Ending) => {
    intake.issue({ kind: 'order', batchId: 'b1', order: { issue: 1 } }, t0);
    const route = { kind: 'route', batchId: 'b1', recipe: 'nip', reason: 'label' } as const;
    intake.issue({ ...route, source: 'label' }, t0);
    const hand = handRunner();
    const manager = fakeWorktrees({ tips: { 'foedrum/b1/implement/1': BLOCKED_TIP } });
    const { merge, calls } = fakeMerge();
    const driver = await openDriver({
      store,
      runner: hand.runner,
      recipes,
      clock: () => t0,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      worktrees: [{ repo: 'acme/app', base: 'origin/main', manager, merge }],
    });
    drivers.push(driver);
    await driver.drive();
    /** Ends the running attempt and drives the batch on. */
    const end = async (attempt: AttemptRef, how: Ending = succeeded): Promise<void> => {
      hand.end(attempt, how);
      await driver.drive();
    };
    await end(ref('gauge'));
    await end(ref('red'));
    await end(ref('implement'), ending);
    /** The revision the worktree of `attempt` was made at. */
    const startOf = (attempt: AttemptRef): string | undefined =>
      manager.calls.flatMap((call) =>
        call.kind === 'create' && attemptKey.encode(call.ref) === attemptKey.encode(attempt)
          ? [call.base]
          : [],
      )[0];
    const ledgerOf = (attempt: AttemptRef) =>
      driver.state().effects.get(effectKey.encode(baseMergeKey(attempt)));
    const merges = () => calls.filter((call) => call.startsWith('merge '));
    return { hand, end, startOf, ledgerOf, merges };
  };

  it("merges main at the start of a fix round that asks for it, and keeps the blocked round's commits", async () => {
    const { hand, startOf, ledgerOf, merges } = await sentBack(blocked({ needsBase: true }));
    assert.deepStrictEqual(hand.started.at(-1), ref('gauge', 2));
    assert.equal(startOf(ref('gauge', 2)), 'refs/heads/foedrum/b1/implement/1');
    assert.deepStrictEqual(merges(), [mergeCall('gauge', 2)]);
    assert.deepStrictEqual(ledgerOf(ref('gauge', 2)), { base: BASE, merged: MERGED });
  });

  it('merges main again at the start of a retry of that fix round', async () => {
    const { hand, end, startOf, merges } = await sentBack(blocked({ needsBase: true }));
    await end(ref('gauge', 2), { kind: 'failed', retryable: true, reason: 'claude crashed' });
    assert.deepStrictEqual(hand.started.at(-1), ref('gauge', 3));
    assert.equal(startOf(ref('gauge', 3)), 'refs/heads/foedrum/b1/implement/1');
    assert.deepStrictEqual(merges(), [mergeCall('gauge', 2), mergeCall('gauge', 3)]);
  });

  it('merges nothing at the start of the step that follows that fix round: regression test', async () => {
    const { hand, end, merges } = await sentBack(blocked({ needsBase: true }));
    await end(ref('gauge', 2));
    assert.deepStrictEqual(hand.started.at(-1), ref('red', 2));
    assert.deepStrictEqual(merges(), [mergeCall('gauge', 2)]);
  });

  it('merges nothing at the start of a fix round that does not ask for main: regression test', async () => {
    const { hand, startOf, merges } = await sentBack(blocked());
    assert.deepStrictEqual(hand.started.at(-1), ref('gauge', 2));
    assert.equal(startOf(ref('gauge', 2)), 'refs/heads/foedrum/b1/implement/1');
    assert.deepStrictEqual(merges(), []);
  });
});
