// A blend whose merge of the base is concluded already (#316): in a findings round the Gauger
// often concludes the merge of main itself, so when the batch is sent to the Blender its start finds
// the base tip in HEAD and nothing in progress. The batch goes on then, instead of Stuck "blend:
// nothing to change". A merge still in progress, or a tree that holds a change, still stops as
// before. Brewed through openDriver on fake worktrees and a runner the test ends by hand; no process
// starts.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type AttemptRef, attemptKey } from '../../src/engine/attempt-key.ts';
import type { BaseMerge, PendingMerge, WorktreeMerged } from '../../src/engine/base-merge.ts';
import type { AttemptEnd, AttemptStart, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { type Driver, openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import type { Batch } from '../../src/engine/fold.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { KeptFile } from '../../src/schemas/store.ts';
import { blenderRecipes } from '../helpers/blend-recipe.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { FAKE_COMMIT, fakeWorktrees } from '../helpers/fake-worktrees.ts';

const t0 = new Date('2026-10-15T12:00:00.000Z');
const BASE = 'b'.repeat(40);
const MERGED = 'c'.repeat(40);
const implement = { batchId: 'b1', stepId: 'implement', attempt: 1 };
const blend = { batchId: 'b1', stepId: 'blend', attempt: 1 };
const green2 = { batchId: 'b1', stepId: 'green', attempt: 2 };
const files: KeptFile[] = [{ path: 'a.ts', status: 'both modified' }];
/** What the Blender's out doc says when the merge it was sent to conclude is concluded already. */
const unchanged: Ending = {
  kind: 'blocked',
  blockerKind: 'unchanged',
  summary: 'the merge of main is already concluded',
};

describe('a blend whose merge of the base is concluded already (#316)', () => {
  let store: EventStore;
  const drivers: Driver[] = [];
  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
  });

  /** A runner whose attempts run until the test ends them. */
  const handRunner = () => {
    const running = new Map<string, (end: AttemptEnd) => void>();
    const started: AttemptRef[] = [];
    const runner: BrewerRunner = {
      start: ({ ref }: AttemptStart) => {
        started.push(ref);
        const key = attemptKey.encode(ref);
        const ended = new Promise<AttemptEnd>((resolve) => running.set(key, resolve));
        return {
          ended,
          stop: () => {
            running.get(key)?.({ ending: { kind: 'cancelled' } });
            running.delete(key);
          },
        };
      },
      progress: (ref) =>
        running.has(attemptKey.encode(ref))
          ? { lastProgressAt: t0, turnsWithoutProgress: 0 }
          : undefined,
    };
    const end = (ref: AttemptRef, ending: Ending): void => {
      const key = attemptKey.encode(ref);
      const resolve = running.get(key);
      assert.ok(resolve, `${key} runs`);
      running.delete(key);
      resolve({ ending });
    };
    const runs = (ref: AttemptRef): boolean => running.has(attemptKey.encode(ref));
    return { runner, started, end, runs };
  };

  /**
   * Batch b1 of the recipe with the Blender, brewed until green's merge of the base at BASE
   * conflicted and the batch was sent to blend. At blend's start `held` says what its worktree
   * holds: the base in HEAD already (`concluded`), with a change or not, or a merge in progress.
   */
  const brewToBlend = async (held: 'concluded' | 'dirty' | 'in progress') => {
    const hand = handRunner();
    let pending: PendingMerge | undefined;
    let merges = 0;
    const merge: BaseMerge = {
      base: 'main',
      push: {
        baseTip: async () => BASE,
        // The base is in HEAD already at blend's start, once green's merge conflicted at it.
        isAncestor: async (commit, of) =>
          commit === of || (merges > 0 && held !== 'in progress' && commit === BASE),
      },
      worktree: {
        head: async () => FAKE_COMMIT,
        parents: async (_path, commit) => (commit === MERGED ? [FAKE_COMMIT, BASE] : []),
        abort: async () => {
          pending = undefined;
        },
        pending: async () => pending,
        dirty: async () => held === 'dirty',
        merge: async (_path, commit, _message, _signal, keep) => {
          merges += 1;
          const result: WorktreeMerged =
            keep === true
              ? { kind: 'kept', files }
              : { kind: 'conflicts', files: files.map(({ path }) => path) };
          if (result.kind === 'kept') pending = { tip: commit, files };
          return result;
        },
      },
    };
    const recipes = blenderRecipes();
    const driver = await openDriver({
      store,
      runner: hand.runner,
      recipes,
      clock: () => t0,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      worktrees: [{ repo: 'acme/app', base: 'origin/main', manager: fakeWorktrees(), merge }],
    });
    drivers.push(driver);
    const intake = createCommandLog({ store, recipes });
    intake.issue({ kind: 'order', batchId: 'b1', order: { issue: 1 } }, t0);
    intake.issue(
      { kind: 'route', batchId: 'b1', recipe: 'pint', reason: 'label', source: 'label' },
      t0,
    );
    await driver.drive();
    hand.end(implement, {
      kind: 'succeeded',
      output: { status: 'done', summary: 'Done', assumptions: [] },
    });
    // Green's merge of the base conflicts, so it never runs: the batch goes to blend, whose start
    // merge keeps the conflict, unless the base is in HEAD already.
    await driver.drive();
    assert.deepStrictEqual(hand.started.slice(0, 1), [implement]);
    return { driver, hand };
  };
  const batchOf = (driver: Driver): Batch => {
    const found = driver.state().batches.get('b1');
    assert.ok(found);
    return found;
  };
  /** Ends the blend as the Blender does when it finds nothing to change, if its brewer runs. */
  const blenderFindsNothing = async ({ driver, hand }: Awaited<ReturnType<typeof brewToBlend>>) => {
    if (hand.runs(blend)) hand.end(blend, unchanged);
    await driver.drive();
  };

  it('goes on to green again, with no Stuck, when the base is in HEAD and the tree is clean', async () => {
    const brewed = await brewToBlend('concluded');
    await blenderFindsNothing(brewed);
    const batch = batchOf(brewed.driver);
    assert.equal(batch.lane.kind, 'brewing', JSON.stringify(batch.lane));
    const attempt = batch.steps.get('blend')?.attempts.get(1);
    assert.ok(attempt?.phase === 'finished', JSON.stringify(attempt));
    assert.equal(attempt.outcome.kind, 'succeeded');
    // Green's first attempt never ran: its merge conflicted. Its second runs on the merged tree.
    assert.deepStrictEqual(
      brewed.hand.started.filter(({ stepId }) => stepId === 'green'),
      [green2],
    );
  });

  it('stops as before when the merge is still in progress, though the brewer finds nothing to change: regression test', async () => {
    const brewed = await brewToBlend('in progress');
    await blenderFindsNothing(brewed);
    const { lane } = batchOf(brewed.driver);
    assert.ok(lane.kind === 'stuck', JSON.stringify(lane));
    assert.deepStrictEqual(lane.reason, {
      kind: 'blocked',
      stepId: 'blend',
      blockerKind: 'unchanged',
      summary: unchanged.summary,
    });
  });

  it('stops as before when the base is in HEAD and the tree holds a change: regression test', async () => {
    const brewed = await brewToBlend('dirty');
    await blenderFindsNothing(brewed);
    const { lane } = batchOf(brewed.driver);
    assert.ok(lane.kind === 'stuck', JSON.stringify(lane));
    assert.equal(lane.reason.kind, 'blocked');
    assert.equal(lane.reason.kind === 'blocked' ? lane.reason.blockerKind : '', 'unchanged');
  });
});
