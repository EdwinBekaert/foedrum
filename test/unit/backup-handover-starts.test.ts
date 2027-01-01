// A session that took over the worktree of an earlier attempt, as the engine reads it later, and the
// starts at which one is taken over or not. Plain events, and drivers on an in-memory store with the
// fake brewer runner and fake worktrees.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { startsAgainOf } from '../../src/brewers/attempt-notes.ts';
import { createRebuilds } from '../../src/brewers/attempt-rebuilds.ts';
import { attemptKey } from '../../src/engine/attempt-key.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { type Driver, type DriverOptions, openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold } from '../../src/engine/fold.ts';
import { madeBy, resumeOf, startedBy } from '../../src/engine/session-resume.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { worktreeClaims } from '../../src/engine/worktree-claims.ts';
import type { Event, StepFiles } from '../../src/schemas/events.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { eventBuilders } from '../helpers/events.ts';
import { behave, fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { FAKE_COMMIT, fakeWorktreeMerge, fakeWorktrees } from '../helpers/fake-worktrees.ts';
import {
  batchOf,
  claude,
  crashed,
  deadlineAt,
  fresh,
  id,
  plan,
  scheduled,
  worktree,
} from '../helpers/session-events.ts';

const t0 = new Date('2026-10-22T12:00:00.000Z');

const filesOf = (name: string): StepFiles => {
  const file = { origin: 'brewery', path: `${name}.md`, version: '1'.repeat(40) } as const;
  return {
    recipe: { ...file, name },
    brewer: { ...file, name },
    lenses: [],
  };
};

const started = (attempt: number, session: Record<string, unknown>, more: object = {}): Event =>
  eventBuilders['step.started']({
    ...plan(attempt),
    session: { agent: 'claude_api', worktree: worktree(1).path, ...session },
    ...more,
  });

const finished = (attempt: number, more: Record<string, unknown> = {}): Event =>
  eventBuilders['step.finished']({
    ...plan(attempt),
    outcome: crashed,
    program: claude,
    ...more,
  });

/** Attempt 1 moved on to a backup, attempt 2 took over its worktree and failed. */
const takenOver = (): Event[] => [
  ...fresh(1),
  scheduled(2),
  started(2, { id: id(2), workingCopyOf: 1 }),
  finished(2),
];

/** Attempt 3 resumed the session that took over. */
const resumedAfter = (): Event[] => [
  ...takenOver(),
  scheduled(3),
  started(3, { id: id(2), resumes: id(2) }),
  finished(3),
];

describe('a session that took over a worktree', () => {
  it('is resumed in that worktree, and began in the attempt that took it over', () => {
    assert.deepStrictEqual(resumeOf(batchOf([...takenOver(), scheduled(3)]), plan(3)), {
      kind: 'resume',
      session: id(2),
      from: plan(1),
      worktree: worktree(1),
    });
    const batch = batchOf(resumedAfter());
    assert.deepStrictEqual(startedBy(batch, plan(3)), plan(2));
    assert.deepStrictEqual(madeBy(batch, plan(3)), plan(1));
  });

  for (const [what, events, leased] of [
    ['its own attempt', takenOver(), 2],
    ['an attempt that resumed it', resumedAfter(), 3],
  ] as const) {
    it(`claims the worktree it took over by the lease of ${what}`, () => {
      const lease = { attemptKey: attemptKey.encode(plan(leased)) } as Parameters<
        typeof worktreeClaims
      >[1][number];
      const ordered = eventBuilders['batch.ordered']({ order: { issue: 1 }, routeBy: deadlineAt });

      const held = worktreeClaims(fold([ordered, ...events]), [lease]).leased;

      assert.ok(
        held.some(({ attempt }) => attempt === 1),
        JSON.stringify(held),
      );
    });
  }

  it('is not told it starts again after an answer: the asking run left it its work', () => {
    const asked: StepOutcome = {
      kind: 'needs_input',
      questions: [{ q: 'Which flag?', options: ['a', 'b'], recommended: 'a', whyBlocking: 'x' }],
    };
    const answered = eventBuilders['step.scheduled']({ ...plan(2), deadlineAt, answered: true });
    const events = [...fresh(1, asked), answered];
    const took = batchOf([...events, started(2, { id: id(2), workingCopyOf: 1 })]);

    assert.equal(startsAgainOf(took, plan(2)), undefined);
    assert.ok(startsAgainOf(batchOf([...events, started(2, { id: id(2) })]), plan(2)));
  });

  it('has the inputs of its attempt made again for the worktree it took over', async () => {
    const state = fold([
      eventBuilders['batch.ordered']({ order: { issue: 1 }, routeBy: deadlineAt }),
      ...takenOver(),
    ]);
    let madeFor: unknown;
    const { rebuilt } = createRebuilds(
      { state: () => state } as unknown as Parameters<typeof createRebuilds>[0],
      {
        brewerOf: () => ({ brewer: { name: 'planner' } }),
        inputsFor: async (_batch: unknown, _ref: unknown, _found: unknown, tree: unknown) => {
          madeFor = tree;
          return { inputs: [], expected: {} };
        },
      } as unknown as Parameters<typeof createRebuilds>[1],
    );

    const { own } = await rebuilt(plan(2));

    assert.deepStrictEqual(own, worktree(1));
    assert.deepStrictEqual(madeFor, worktree(1));
  });
});

describe('a start that may take over a worktree', () => {
  let store: EventStore;
  const drivers: Driver[] = [];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
  });

  const KINDS: Record<string, string> = { claude_sub: 'claude', claude_api: 'other' };

  /**
   * Drives a routed batch holding `events`, whose backup is claude_api, and gives the start of
   * attempt `n` of plan.
   */
  const startOf = async (
    n: number,
    events: readonly Event[],
    {
      kindOf = (agent: string): string | undefined => KINDS[agent],
      manager = fakeWorktrees(),
      ...options
    }: {
      kindOf?: (agent: string) => string | undefined;
      manager?: ReturnType<typeof fakeWorktrees>;
    } & Partial<DriverOptions> = {},
  ) => {
    const recipes = fakeRecipes({ pint: fakeRecipe({ steps: ['plan'], maxAttempts: 3 }) });
    const intake = createCommandLog({ store, recipes });
    intake.issue({ kind: 'order', batchId: 'b1', order: { issue: 1 } }, t0);
    intake.issue(
      { kind: 'route', batchId: 'b1', recipe: 'pint', reason: 'label', source: 'label' },
      t0,
    );
    // Routing scheduled attempt 1 already.
    for (const event of events) store.withTransaction((tx) => tx.append(event));
    const driver = await openDriver({
      store,
      runner: fakeBrewerRunner({ plan: [behave.succeed()] }),
      recipes,
      clock: () => t0,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      worktrees: [{ repo: 'acme/app', base: 'origin/main', manager }],
      sessionId: () => id(9),
      resumes: () => true,
      backups: { backed: () => true, pick: async () => ({ agent: 'claude_api' }), kindOf },
      ...options,
    });
    drivers.push(driver);
    await driver.drive();
    const found = store
      .eventsAfter(0)
      .flatMap(({ event }) =>
        event.type === 'step.started' && event.attempt === n ? [event] : [],
      );
    assert.equal(found.length, 1, `plan#${n} started`);
    return found[0] as (typeof found)[number];
  };

  /** Attempt 1 ended as `more` says and moved on; attempt 2 is scheduled. */
  const movedOn = (more: Record<string, unknown> = {}): Event[] => [
    ...fresh(1).slice(1, 2),
    finished(1, { movedOn: true, ...more }),
    scheduled(2),
  ];

  it('takes it over after a turn overrun too, whose work it holds', async () => {
    const outcome = { ...crashed, overran: 'turns' };

    const start = await startOf(2, movedOn({ outcome }));

    assert.equal(start.session?.workingCopyOf, 1);
    assert.equal(start.session?.fallback, 'plan#1 ran on another kind of agent');
    assert.equal(start.worktree, undefined);
  });

  it('names the attempt that ran on the other kind when a worktree is taken over again', async () => {
    // claude made the worktree, the other kind took it over, and claude takes it over again.
    const events = [...takenOver().slice(1), scheduled(3)];
    const backups = {
      backed: () => true,
      pick: async () => ({ agent: 'claude_sub' }),
      kindOf: (agent: string) => KINDS[agent],
    };

    const start = await startOf(3, events, { backups });

    assert.equal(start.session?.agent, 'claude_sub');
    assert.equal(start.session?.workingCopyOf, 1);
    assert.equal(start.session?.fallback, 'plan#2 ran on another kind of agent');
  });

  it('merges no base into a worktree it takes over for a step that was not sent back', async () => {
    const manager = fakeWorktrees();
    const merged: string[] = [];
    const worktreeMerge = fakeWorktreeMerge();
    const merge = {
      base: 'main',
      push: { baseTip: async () => 'b'.repeat(40), isAncestor: async () => false },
      worktree: {
        ...worktreeMerge,
        merge: async (...args: Parameters<typeof worktreeMerge.merge>) => {
          merged.push(args[0]);
          return worktreeMerge.merge(...args);
        },
      },
    };
    // A step that merges the base at a start of its own.
    const recipe = fakeRecipe({ steps: ['plan'], maxAttempts: 3, merges: ['plan'] });

    const start = await startOf(2, movedOn(), {
      manager,
      recipes: fakeRecipes({ pint: recipe }),
      worktrees: [{ repo: 'acme/app', base: 'origin/main', manager, merge }],
    });

    assert.equal(start.session?.workingCopyOf, 1);
    assert.deepStrictEqual(merged, []);
  });

  it('merges the tip the remote gives into a routed fix it takes over', async () => {
    // The clone's own base tip is the one a fetch of `create` would have left there, now old.
    const manager = fakeWorktrees({ baseTip: () => 'd'.repeat(40) });
    const merged: string[][] = [];
    const worktreeMerge = fakeWorktreeMerge();
    const merge = {
      base: 'main',
      push: { baseTip: async () => 'b'.repeat(40), isAncestor: async () => false },
      worktree: {
        ...worktreeMerge,
        merge: async (...args: Parameters<typeof worktreeMerge.merge>) => {
          merged.push([args[0], args[1]]);
          return worktreeMerge.merge(...args);
        },
      },
    };
    const start = '2'.repeat(40);
    const conflict = { kind: 'conflict', tip: 'e'.repeat(40) } as const;
    const output = { status: 'done', summary: 'Planned', assumptions: [] };
    // Attempt 2 is the fix of a conflict, which attempt 3 takes over.
    const events: Event[] = [
      ...fresh(1).slice(1, 2),
      finished(1, { outcome: { kind: 'succeeded', output } }),
      eventBuilders['step.scheduled']({
        ...plan(2),
        deadlineAt,
        route: { from: 'green', why: 'failed', cause: conflict },
      }),
      started(
        2,
        { id: id(2), agent: 'claude_sub', worktree: worktree(2).path },
        { worktree: { ...worktree(2), commit: start } },
      ),
      finished(2, { movedOn: true }),
      scheduled(3),
    ];

    const taken = await startOf(3, events, {
      manager,
      worktrees: [{ repo: 'acme/app', base: 'origin/main', manager, merge }],
    });

    assert.equal(taken.session?.workingCopyOf, 2);
    assert.deepStrictEqual(
      manager.calls.filter((call) => call.kind === 'recreate'),
      [{ kind: 'recreate', ref: plan(2), commit: start }],
    );
    assert.deepStrictEqual(merged, [[join(manager.root, 'b1', 'plan', '2'), 'b'.repeat(40)]]);
  });

  for (const unknown of ['claude_sub', 'claude_api']) {
    it(`resumes the session when the kind of ${unknown} is unknown`, async () => {
      const kindOf = (agent: string) => (agent === unknown ? undefined : KINDS[agent]);

      const start = await startOf(2, movedOn(), { kindOf });

      assert.equal(start.session?.resumes, id(1));
    });
  }

  it('starts in a worktree of its own when the one to take over cannot be given back', async () => {
    const manager = fakeWorktrees({ refuseRecreate: () => 'the branch is gone' });

    const start = await startOf(2, movedOn(), { manager });

    assert.equal(
      start.session?.fallback,
      'the worktree of plan#1 could not be recreated: the branch is gone',
    );
    assert.equal(start.session?.workingCopyOf, undefined);
    assert.equal(start.worktree?.commit, FAKE_COMMIT);
  });

  it('resumes a session that took one over there, holding the files that session read', async () => {
    const manager = fakeWorktrees();
    const events = [
      { ...fresh(1)[1], files: filesOf('first') } as Event,
      ...fresh(1).slice(2),
      scheduled(2),
      started(2, { id: id(2), workingCopyOf: 1 }, { files: filesOf('second') }),
      finished(2),
      scheduled(3),
    ];

    const start = await startOf(3, events, { manager });

    assert.equal(start.session?.resumes, id(2));
    assert.deepStrictEqual(start.files, filesOf('second'));
    assert.deepStrictEqual(
      manager.calls.flatMap((call) => (call.kind === 'recreate' ? [call.ref] : [])),
      [plan(1)],
    );
  });

  describe("of a Brewery order's checkouts", () => {
    const checkouts = ['app', 'web'].map((name) => ({
      repo: `acme/${name}`,
      path: `work/orders/1/${name}`,
      commit: FAKE_COMMIT,
    }));
    const first: Event[] = [
      started(1, { id: id(1), agent: 'claude_sub', worktree: 'work/orders/1' }, { checkouts }),
      finished(1, { movedOn: true }),
      scheduled(2),
    ];
    const several = () => ({
      worktrees: ['acme/app', 'acme/web'].map((repo) => ({
        repo,
        base: 'origin/main',
        manager: fakeWorktrees(),
      })),
      reads: () => true,
    });

    it('starts anew on another kind of agent: they hold no work to go on with', async () => {
      const start = await startOf(2, first, several());

      assert.equal(start.session?.fallback, 'plan#1 ran on another kind of agent');
      assert.equal(start.session?.resumes, undefined);
      assert.equal(start.session?.workingCopyOf, undefined);
      assert.equal(start.checkouts?.length, 2);
    });

    it('starts anew after a backup lost the session', async () => {
      const lost = {
        kind: 'failed',
        retryable: true,
        reason: 'no conversation found',
        lostSession: true,
      };
      const events = [
        ...first,
        started(2, { id: id(1), resumes: id(1), worktree: 'work/orders/1' }),
        finished(2, { outcome: lost }),
        scheduled(3),
      ];

      const start = await startOf(3, events, several());

      assert.equal(start.session?.fallback, 'plan#2 could not resume its session');
      assert.equal(start.session?.resumes, undefined);
    });
  });
});
