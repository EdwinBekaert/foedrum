// The base a batch's latest merge brought in, read from the ledger: a merge whose conflicts a
// brewer concluded counts as the base merged at its tip; and why a done
// with that merge unconcluded fails; and the merge at the start of a routed fix, on a scripted
// worktree. Pure.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  type BaseMerge,
  baseMergeKey,
  baseMergeTarget,
  type MergeLine,
  mergedBase,
  mergedBaseOnLine,
  mergeRouteOf,
  routedMerge,
  unconcludedMerge,
} from '../../src/engine/base-merge.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { KeptFile } from '../../src/schemas/store.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

const deadlineAt = '2026-12-31T00:00:00.000Z';
const ref = (attempt: number) => ({ batchId: 'b1', stepId: 'implement', attempt });
const kept = (base: string) => ({
  base,
  kept: { files: [{ path: 'a.ts', status: 'both modified' }], more: 0 },
});
/** Attempt `attempt` of implement, its start merge recorded as `result`, ending `outcome`. */
const attempt = (
  attempt: number,
  result: unknown,
  outcome: Extract<Event, { type: 'step.finished' }>['outcome'],
  started: Partial<Extract<Event, { type: 'step.started' }>> = {},
): Event[] => [
  eventBuilders['step.scheduled']({
    ...ref(attempt),
    deadlineAt,
    ...(attempt === 1 ? {} : { retry: true }),
  }),
  eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref(attempt), ...started }),
  eventBuilders['effect.applied']({ key: effectKey.encode(baseMergeKey(ref(attempt))), result }),
  eventBuilders['step.finished']({ at: '2026-10-15T12:00:00.000Z', ...ref(attempt), outcome }),
];
const ordered: Event[] = [
  eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 1 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: 'b1', recipe: 'nip', reason: 'label' }),
];
const failed = { kind: 'failed', retryable: true, reason: 'the merge is not concluded' } as const;
const succeeded = { kind: 'succeeded', output: null } as const;

describe('mergedBase', () => {
  const first = 'a'.repeat(40);
  const tip = 'e'.repeat(40);

  it('counts a kept merge as the base merged at its tip, the latest winning', () => {
    const state = fold([
      ...ordered,
      ...attempt(1, { base: first, merged: 'c'.repeat(40) }, failed),
      ...attempt(2, kept(tip), succeeded),
    ]);
    assert.equal(mergedBase(state, 'b1'), tip);
  });

  it('never counts a kept merge whose attempt did not conclude it', () => {
    const state = fold([...ordered, ...attempt(1, kept(tip), failed)]);
    assert.equal(mergedBase(state, 'b1'), undefined);
  });

  it('counts the kept merge of a resumed attempt that a later resume of its session carried on', () => {
    const session = '0f8fad5b-d9cb-469f-a165-708677289500';
    const path = '/work/implement-1';
    const worktree = { repo: 'acme/app', path, branch: 'foedrum/b1/implement/1', commit: first };
    const resumes = {
      session: { id: session, agent: 'claude_sub', resumes: session, worktree: path },
    };
    const newer = 'f'.repeat(40);
    const state = fold([
      ...ordered,
      ...attempt(1, kept(tip), failed, {
        session: { id: session, agent: 'claude_sub', worktree: path },
        worktree,
      }),
      // The first resume merged a newer tip in the same worktree, then failed.
      ...attempt(2, kept(newer), failed, resumes),
      ...attempt(3, { base: newer }, succeeded, resumes),
    ]);
    assert.equal(mergedBase(state, 'b1'), newer);
  });

  it("counts a merge commit whatever its attempt's outcome, as green's own while green runs", () => {
    const merged = { base: tip, merged: 'c'.repeat(40) };
    const running: Event[] = [
      eventBuilders['step.scheduled']({ ...ref(1), deadlineAt }),
      eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref(1) }),
      eventBuilders['effect.applied']({
        key: effectKey.encode(baseMergeKey(ref(1))),
        result: merged,
      }),
    ];
    assert.equal(mergedBase(fold([...ordered, ...running]), 'b1'), tip);
    assert.equal(mergedBase(fold([...ordered, ...attempt(1, merged, failed)]), 'b1'), tip);
  });

  it('counts a kept merge that a retry resuming its session carried on to a success', () => {
    const session = '0f8fad5b-d9cb-469f-a165-708677289500';
    const path = '/work/implement-1';
    const worktree = { repo: 'acme/app', path, branch: 'foedrum/b1/implement/1', commit: first };
    const state = fold([
      ...ordered,
      ...attempt(1, kept(tip), failed, {
        session: { id: session, agent: 'claude_sub', worktree: path },
        worktree,
      }),
      // The resumed attempt finds the tip in its HEAD already: nothing new to merge.
      ...attempt(2, { base: tip }, succeeded, {
        session: { id: session, agent: 'claude_sub', resumes: session, worktree: path },
      }),
    ]);
    assert.equal(mergedBase(state, 'b1'), tip);
  });
});

describe('mergedBaseOnLine (ADR 0452)', () => {
  const head = '1'.repeat(40);
  const tip = 'e'.repeat(40);
  const earlier = 'a'.repeat(40);
  const merge = 'c'.repeat(40);
  const earlierMerge = 'd'.repeat(40);
  /** A git that says the commits `on` are ancestors of the head, and which commits it was asked. */
  const lineOf = (...on: string[]) => {
    const asked: string[] = [];
    const line: MergeLine = {
      head,
      isAncestor: async (commit, of) => {
        asked.push(`${commit} of ${of}`);
        return on.includes(commit);
      },
    };
    return { line, asked };
  };

  it('counts the base of a merge whose commit the head holds', async () => {
    const state = fold([...ordered, ...attempt(1, { base: tip, merged: merge }, succeeded)]);
    const { line, asked } = lineOf(merge);
    assert.equal(await mergedBaseOnLine(state, 'b1', line), tip);
    assert.deepEqual(asked, [`${merge} of ${head}`]);
  });

  it("passes over a failed attempt's merge whose commit the head does not hold", async () => {
    const state = fold([...ordered, ...attempt(1, { base: tip, merged: merge }, failed)]);
    assert.equal(await mergedBaseOnLine(state, 'b1', lineOf().line), undefined);
  });

  it('falls back to the merge before it when the latest merge is off the line', async () => {
    const state = fold([
      ...ordered,
      ...attempt(1, { base: earlier, merged: earlierMerge }, succeeded),
      ...attempt(2, { base: tip, merged: merge }, failed),
    ]);
    assert.equal(await mergedBaseOnLine(state, 'b1', lineOf(earlierMerge).line), earlier);
  });

  it('takes the latest merge when the head holds both', async () => {
    const state = fold([
      ...ordered,
      ...attempt(1, { base: earlier, merged: earlierMerge }, succeeded),
      ...attempt(2, { base: tip, merged: merge }, succeeded),
    ]);
    assert.equal(await mergedBaseOnLine(state, 'b1', lineOf(earlierMerge, merge).line), tip);
  });

  it('counts a kept merge that a success concluded, as mergedBase does', async () => {
    const state = fold([...ordered, ...attempt(1, kept(tip), succeeded)]);
    const line: MergeLine = { head, isAncestor: async () => true };
    assert.equal(await mergedBaseOnLine(state, 'b1', line), tip);
  });

  it('finds nothing in a batch that merged nothing, and asks git nothing', async () => {
    const state = fold([...ordered, ...attempt(1, { base: tip }, succeeded)]);
    const { line, asked } = lineOf();
    assert.equal(await mergedBaseOnLine(state, 'b1', line), undefined);
    assert.deepEqual(asked, []);
  });
});

describe('unconcludedMerge', () => {
  const tip = 'e'.repeat(40);
  const merge = (files: KeptFile[]): BaseMerge => ({
    base: 'main',
    push: { baseTip: async () => tip, isAncestor: async () => false },
    worktree: {
      head: async () => 'a'.repeat(40),
      parents: async () => [],
      abort: async () => {},
      pending: async () => ({ tip, files }),
      dirty: async () => false,
      merge: async () => ({ kind: 'kept', files }),
    },
  });

  it('names at most 50 of the files still unmerged, and how many more', async () => {
    const files: KeptFile[] = Array.from({ length: 52 }, (_, n) => ({
      path: `f${n}.ts`,
      status: 'both modified',
    }));
    const reason = await unconcludedMerge(merge(files), '/work/tree', {
      base: tip,
      kept: { files: [], more: 0 },
    });
    const named = files.slice(0, 50).map(({ path }) => path);
    assert.equal(
      reason,
      `the merge of main at ${tip} is still in progress, with ${named.join(', ')} and 2 more unmerged: resolve each file, git add it and git commit the merge`,
    );
  });
});

describe('mergeRouteOf: the route that makes a round merge the base at its start (#1307, ADR 0502)', () => {
  const tip = 'e'.repeat(40);
  /** Batch b1 whose implement#1 ran, then attempt 2 as `route` scheduled it, and a retry of it. */
  const batchOf = (route: Extract<Event, { type: 'step.scheduled' }>['route']) => {
    const events: Event[] = [
      ...ordered,
      eventBuilders['step.scheduled']({ ...ref(1), deadlineAt }),
      eventBuilders['step.scheduled']({ ...ref(2), deadlineAt, route }),
      eventBuilders['step.scheduled']({ ...ref(3), deadlineAt, retry: true }),
    ];
    const batch = fold(events).batches.get('b1');
    assert.ok(batch);
    return batch;
  };

  it("names the route of a check step's failed run, whose round merges the base", () => {
    const route = { from: 'green', why: 'failed' } as const;
    assert.deepEqual(mergeRouteOf(batchOf(route), ref(2)), route);
    assert.equal(routedMerge(batchOf(route), ref(2)), true);
  });

  it('names it for a retry of that round too', () => {
    const route = { from: 'green', why: 'failed' } as const;
    assert.deepEqual(mergeRouteOf(batchOf(route), ref(3)), route);
    assert.equal(routedMerge(batchOf(route), ref(3)), true);
  });

  it("names the route of a check step's conflict with the base: regression test", () => {
    const route = { from: 'green', why: 'failed', cause: { kind: 'conflict', tip } } as const;
    assert.deepEqual(mergeRouteOf(batchOf(route), ref(2)), route);
    assert.equal(routedMerge(batchOf(route), ref(3)), true);
  });

  it('names no route for the first attempt of a step: regression test', () => {
    assert.equal(mergeRouteOf(batchOf({ from: 'green', why: 'failed' }), ref(1)), undefined);
    assert.equal(routedMerge(batchOf({ from: 'green', why: 'failed' }), ref(1)), false);
  });

  it('names no route for a round the findings of a step sent back: regression test', () => {
    const route = { from: 'taste', why: 'findings' } as const;
    assert.equal(mergeRouteOf(batchOf(route), ref(2)), undefined);
    assert.equal(routedMerge(batchOf(route), ref(3)), false);
  });
});

describe('baseMergeTarget, keeping a conflict at the start of a routed fix (ADR 0244)', () => {
  const start = 'a'.repeat(40);
  const tip = 'e'.repeat(40);
  const moved = '1'.repeat(40);
  const concluded = '2'.repeat(40);
  const after = '3'.repeat(40);
  const key = effectKey.encode(baseMergeKey(ref(2)));
  const files: KeptFile[] = [{ path: 'readme.txt', status: 'both modified' }];

  it('merges again from a HEAD that moved past the start without the merge, and finds nothing new once HEAD holds the tip', async () => {
    // A resumed worktree recreated on its branch: the brewer's commit after the start, no merge.
    let head = moved;
    const merges: string[] = [];
    const merge: BaseMerge = {
      base: 'main',
      push: {
        baseTip: async () => tip,
        // Only the commits after the brewer concluded the merge hold the tip.
        isAncestor: async (commit, of) => commit === tip && (of === concluded || of === after),
      },
      worktree: {
        head: async () => head,
        parents: async (_path, commit) =>
          ({ [moved]: [start], [concluded]: [moved, tip], [after]: [concluded] })[commit] ?? [],
        abort: async () => assert.fail('a kept merge is never aborted'),
        pending: async () => undefined,
        dirty: async () => false,
        merge: async (_path, commit, _message, _signal, keep) => {
          merges.push(`${commit} into ${head}${keep === true ? ', kept' : ''}`);
          return { kind: 'kept', files };
        },
      },
    };
    const target = () => baseMergeTarget(merge, { path: '/work/tree', start }, 'implement', true);
    assert.equal(await target().find(key), undefined);
    assert.deepEqual(await target().apply(key), { base: tip, kept: { files, more: 0 } });
    assert.deepEqual(merges, [`${tip} into ${moved}, kept`]);
    // Concluded, then one more commit: HEAD holds the tip, so nothing is merged.
    head = after;
    assert.equal(await target().find(key), undefined);
    assert.deepEqual(await target().apply(key), { base: tip });
    assert.deepEqual(merges, [`${tip} into ${moved}, kept`]);
  });
});

describe('baseMergeTarget: a merge the brewer made is never found as the base merge (ADR 1798c)', () => {
  const start = 'a'.repeat(40);
  const tip = 'e'.repeat(40);
  const own = 'b'.repeat(40);
  const mergedOwn = 'c'.repeat(40);
  const key = effectKey.encode(baseMergeKey(ref(2)));
  const files: KeptFile[] = [{ path: 'test/add.test.ts', status: 'both modified' }];

  it("aborts the brewer's own merge in progress in a resumed worktree, and records no base tip for it", async () => {
    const aborted: string[] = [];
    const merge: BaseMerge = {
      base: 'main',
      // The base's tip holds none of the brewer's branch.
      push: { baseTip: async () => tip, isAncestor: async () => false },
      worktree: {
        head: async () => start,
        parents: async () => [],
        abort: async (path) => {
          aborted.push(path);
        },
        pending: async () => (aborted.length === 0 ? { tip: own, files } : undefined),
        dirty: async () => false,
        merge: async () => ({ kind: 'kept', files }),
      },
    };
    const found = await baseMergeTarget(
      merge,
      { path: '/work/tree', start },
      'implement',
      true,
    ).find(key);
    assert.equal(found, undefined);
    assert.deepEqual(aborted, ['/work/tree']);
  });

  it('finds no base merge in a HEAD that merged a commit the base does not hold', async () => {
    const merge: BaseMerge = {
      base: 'main',
      push: { baseTip: async () => tip, isAncestor: async () => false },
      worktree: {
        head: async () => mergedOwn,
        parents: async () => [start, own],
        abort: async () => assert.fail('a kept merge is never aborted'),
        pending: async () => undefined,
        dirty: async () => false,
        merge: async () => ({ kind: 'kept', files }),
      },
    };
    const found = await baseMergeTarget(
      merge,
      { path: '/work/tree', start },
      'implement',
      true,
    ).find(key);
    assert.equal(found, undefined);
  });

  it('still finds a merge in progress of the base tip itself: regression test', async () => {
    const merge: BaseMerge = {
      base: 'main',
      push: { baseTip: async () => tip, isAncestor: async () => false },
      worktree: {
        head: async () => start,
        parents: async () => [],
        abort: async () => assert.fail('a base merge in progress is kept'),
        pending: async () => ({ tip, files }),
        dirty: async () => false,
        merge: async () => ({ kind: 'kept', files }),
      },
    };
    const found = await baseMergeTarget(
      merge,
      { path: '/work/tree', start },
      'implement',
      true,
    ).find(key);
    assert.deepEqual(found?.result, { base: tip, kept: { files, more: 0 } });
  });
});
