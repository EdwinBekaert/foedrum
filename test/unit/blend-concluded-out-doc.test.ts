// What the engine reads of a blend's worktree before it takes an `unchanged` end as nothing to do
// (#316), through openDriver on fake worktrees and a runner the test ends by hand: the Blender's own
// out doc, untracked in the worktree, is no change; a merge still in progress is one; a clean merge
// commit its start made is none; git that cannot answer leaves the end as the Blender gave it.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type AttemptRef, attemptKey } from '../../src/engine/attempt-key.ts';
import type { BaseMerge, PendingMerge, WorktreeMerge } from '../../src/engine/base-merge.ts';
import type { AttemptEnd, AttemptStart, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { type Driver, openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import type { KeptFile } from '../../src/schemas/store.ts';
import { attemptFolder } from '../../src/workspace/attempt-worktrees.ts';
import { openWorktreeMerge } from '../../src/workspace/base-merge-git.ts';
import { fakeGit, ok, suiteFolders } from '../helpers/attempt-worktrees.ts';
import { blenderRecipes } from '../helpers/blend-recipe.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { FAKE_COMMIT, fakeWorktrees } from '../helpers/fake-worktrees.ts';

const nextFolder = suiteFolders('blend-concluded-out-doc');
const t0 = new Date('2026-10-15T12:00:00.000Z');
const BASE = 'b'.repeat(40);
const MERGED = 'c'.repeat(40);
const implement = { batchId: 'b1', stepId: 'implement', attempt: 1 };
const blend = { batchId: 'b1', stepId: 'blend', attempt: 1 };
const green2 = { batchId: 'b1', stepId: 'green', attempt: 2 };
const files: KeptFile[] = [{ path: 'a.ts', status: 'both modified' }];
const OUT_DOC = 'blend.md';
const unchanged: Ending = {
  kind: 'blocked',
  blockerKind: 'unchanged',
  summary: 'the merge of main is already concluded',
};

/** What the blend's worktree holds when it ends, as the engine reads it. */
interface Held {
  /** The base is in HEAD at blend's start already, once green's merge of it conflicted. */
  inHead?: boolean;
  /** A merge left in progress in the worktree. */
  pending?: PendingMerge;
  /** What `git status --porcelain` prints there; the real shell reads it. */
  status?: string;
  /** Makes the read of the worktree's changes throw. */
  broken?: boolean;
}

describe('a blend that ends unchanged, by what its worktree holds (#316)', () => {
  let store: EventStore;
  const drivers: Driver[] = [];
  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
  });

  const brewToBlend = async (held: Held) => {
    const root = nextFolder();
    const clone = join(root, 'clone');
    const common = join(clone, '.git');
    const path = join(root, ...attemptFolder(blend).split('/'));
    const record = join(common, 'worktrees', 'blend');
    mkdirSync(record, { recursive: true });
    mkdirSync(path, { recursive: true });
    writeFileSync(join(record, 'gitdir'), `${join(path, '.git')}\n`);
    const git = fakeGit((_cwd, args) => {
      if (args.includes('--git-common-dir')) return ok(`${common}\n`);
      return args.includes('status') ? ok(held.status ?? '') : undefined;
    });
    const real = openWorktreeMerge({ git: git.git, clone });
    const outDocsAsked: (string | undefined)[] = [];
    const running = new Map<string, (end: AttemptEnd) => void>();
    const started: AttemptRef[] = [];
    const runner: BrewerRunner = {
      start: ({ ref }: AttemptStart) => {
        started.push(ref);
        const key = attemptKey.encode(ref);
        const ended = new Promise<AttemptEnd>((resolve) => running.set(key, resolve));
        return { ended, stop: () => running.delete(key) };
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
    let merges = 0;
    const worktree: WorktreeMerge = {
      head: async () => FAKE_COMMIT,
      parents: async (_path, commit) => (commit === MERGED ? [FAKE_COMMIT, BASE] : []),
      abort: async () => {},
      // Left by the brewer: the blend's start found none, or its merge would have kept it.
      pending: async () =>
        started.some(({ stepId }) => stepId === 'blend') ? held.pending : undefined,
      dirty: async (at, outDoc, signal) => {
        outDocsAsked.push(outDoc);
        if (held.broken === true) throw new Error('git status broke');
        return real.dirty(at, outDoc, signal);
      },
      merge: async (_path, _commit, _message, _signal, keep) => {
        merges += 1;
        return keep === true && held.inHead !== true
          ? { kind: 'merged', commit: MERGED }
          : { kind: 'conflicts', files: files.map(({ path: file }) => file) };
      },
    };
    const merge: BaseMerge = {
      base: 'main',
      push: {
        baseTip: async () => BASE,
        isAncestor: async (commit, of) =>
          commit === of || (merges > 0 && held.inHead === true && commit === BASE),
      },
      worktree,
    };
    const recipes = blenderRecipes();
    const driver = await openDriver({
      store,
      runner,
      recipes,
      clock: () => t0,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: ({ stepId }) => ({
        outDoc: { file: stepId === 'blend' ? OUT_DOC : 'out.md', schema: OutDocFrontmatter },
      }),
      worktrees: [
        { repo: 'acme/app', base: 'origin/main', manager: fakeWorktrees({ root }), merge },
      ],
    });
    drivers.push(driver);
    const intake = createCommandLog({ store, recipes });
    intake.issue({ kind: 'order', batchId: 'b1', order: { issue: 1 } }, t0);
    intake.issue(
      { kind: 'route', batchId: 'b1', recipe: 'pint', reason: 'label', source: 'label' },
      t0,
    );
    await driver.drive();
    end(implement, {
      kind: 'succeeded',
      output: { status: 'done', summary: 'Done', assumptions: [] },
    });
    // Green's merge of the base conflicts, so the batch goes to blend.
    await driver.drive();
    if (running.has(attemptKey.encode(blend))) end(blend, unchanged);
    // The real shell reads the worktree from disk: the end lands some turns after the drive.
    const finished = () =>
      driver.state().batches.get('b1')?.steps.get('blend')?.attempts.get(1)?.phase === 'finished';
    const until = performance.now() + 10_000;
    while (performance.now() < until && !finished()) {
      await driver.drive();
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.ok(finished(), 'the blend ended');
    await driver.drive();
    const batch = driver.state().batches.get('b1');
    assert.ok(batch);
    return { batch, started, outDocsAsked };
  };

  const stuckOnUnchanged = ({ batch }: Awaited<ReturnType<typeof brewToBlend>>): void => {
    assert.ok(batch.lane.kind === 'stuck', JSON.stringify(batch.lane));
    assert.deepStrictEqual(batch.lane.reason, {
      kind: 'blocked',
      stepId: 'blend',
      blockerKind: 'unchanged',
      summary: unchanged.summary,
    });
  };

  it('goes on when the only untracked file is the blend’s own out doc', async () => {
    const brewed = await brewToBlend({ inHead: true, status: `?? ${OUT_DOC}\n` });
    assert.equal(brewed.batch.lane.kind, 'brewing', JSON.stringify(brewed.batch.lane));
    assert.deepStrictEqual(
      brewed.started.filter(({ stepId }) => stepId === 'green'),
      [green2],
    );
    assert.deepStrictEqual(brewed.outDocsAsked, [OUT_DOC]);
  });

  it('stops when the out doc is there beside another untracked file', async () => {
    stuckOnUnchanged(await brewToBlend({ inHead: true, status: `?? ${OUT_DOC}\n?? notes.txt\n` }));
  });

  it('stops when a merge is still in progress, though HEAD holds the base', async () => {
    stuckOnUnchanged(await brewToBlend({ inHead: true, pending: { tip: BASE, files: [] } }));
  });

  it('goes on when its start merged the base into a commit of its own and the tree is clean', async () => {
    const brewed = await brewToBlend({ inHead: false });
    assert.equal(brewed.batch.lane.kind, 'brewing', JSON.stringify(brewed.batch.lane));
  });

  it('stops, and never runs the blend again, when git cannot read the worktree', async () => {
    const brewed = await brewToBlend({ inHead: true, broken: true });
    stuckOnUnchanged(brewed);
    assert.deepStrictEqual(
      brewed.started.filter(({ stepId }) => stepId === 'blend'),
      [blend],
    );
  });
});
