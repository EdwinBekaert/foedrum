// A prove attempt through the driver: its worktree is made at the commit its source
// started at, in the repository of that worktree, by `fromCommit`; a commit the clone cannot give
// ends it unrun, with no brewer started and no worktree of the base made instead. An in-memory store,
// fake worktree managers and a runner the test ends by hand; no git, no GitHub.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { AttemptRef } from '../../src/engine/attempt-key.ts';
import { attemptKey } from '../../src/engine/attempt-key.ts';
import type { AttemptEnd, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { type Driver, type DriverOptions, openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { attemptBranch, attemptFolder } from '../../src/workspace/attempt-worktrees.ts';
import type { StartCommit } from '../../src/workspace/attempt-worktrees-git.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import {
  attemptReadEvent,
  eventBuilders,
  proofChosenEvent,
  recipeChosenBy,
} from '../helpers/events.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { type FakeWorktrees, fakeWorktrees, type WorktreeCall } from '../helpers/fake-worktrees.ts';

const t0 = new Date('2026-11-10T12:00:00.000Z');
const recipes = fakeRecipes({
  // Brewery batch b1 proves the rules its crop proposed, at `prove`, before `act`.
  repitch: fakeRecipe({
    steps: ['crop', 'prove', 'act'],
    proposes: ['crop'],
    proves: { prove: 'crop' },
    maxAttempts: 5,
    pullRequests: [],
  }),
  // The recipe of the source batch, whose attempt a proof runs again.
  nip: fakeRecipe({ steps: ['taste'] }),
});
const sha = 'c'.repeat(40);
const source = { batch: '908-1', step: 'taste', attempt: 1 };
const proveRef = (attempt: number): AttemptRef => ({ batchId: 'b1', stepId: 'prove', attempt });

/** The finished attempt `source` names, of the batch 908-1 of acme/web, which started at `sha` there. */
const sourceEvents = (): Event[] => {
  const ref = { batchId: '908-1', stepId: 'taste', attempt: 1 };
  const at = t0.toISOString();
  return [
    eventBuilders['batch.ordered']({ batchId: '908-1', order: { issue: 908, repo: 'acme/web' } }),
    recipeChosenBy.label({ batchId: '908-1', recipe: 'nip', reason: 'label' }),
    eventBuilders['step.scheduled'](ref),
    eventBuilders['step.started']({
      ...ref,
      at,
      worktree: { repo: 'acme/web', path: 'work/908-1', branch: 'foedrum/908-1', commit: sha },
    }),
    attemptReadEvent({ ...ref, at }),
    eventBuilders['step.finished']({ ...ref, at }),
  ];
};

/** Brewery batch b1, whose prove attempt 1 waits to run the proof of that source. */
const proveEvents = (): Event[] => [
  eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100 } }),
  recipeChosenBy.label({ batchId: 'b1', recipe: 'repitch', reason: 'label' }),
  eventBuilders['step.scheduled'](proveRef(1)),
  proofChosenEvent({ ...proveRef(1), proposal: 'poll-needs-a-deadline', source }),
];

/** An ordinary order of acme/web, whose first attempt waits to start. */
const plainEvents = (): Event[] => [
  eventBuilders['batch.ordered']({ batchId: '77-1', order: { issue: 77, repo: 'acme/web' } }),
  recipeChosenBy.label({ batchId: '77-1', recipe: 'nip', reason: 'label' }),
  eventBuilders['step.scheduled']({ batchId: '77-1', stepId: 'taste', attempt: 1 }),
];

/** A runner whose attempts run until the test ends them. */
const handRunner = () => {
  const started: AttemptRef[] = [];
  const runner: BrewerRunner = {
    start: ({ ref }) => {
      started.push(ref);
      const ended = new Promise<AttemptEnd>(() => {});
      return { ended, stop: () => {} };
    },
    progress: (ref) =>
      started.some((each) => attemptKey.encode(each) === attemptKey.encode(ref))
        ? { lastProgressAt: t0, turnsWithoutProgress: 0 }
        : undefined,
  };
  return { runner, started };
};

/** Every call of a manager but its cleanups, which the driver makes whatever it starts. */
const madeBy = (manager: FakeWorktrees): WorktreeCall[] =>
  manager.calls.filter((call) => call.kind !== 'clean');

/** The calls of a manager made for an attempt of the batch `batchId`. */
const madeFor = (manager: FakeWorktrees, batchId: string): WorktreeCall[] =>
  manager.calls.filter((call) => call.kind !== 'clean' && call.ref.batchId === batchId);

describe('a prove attempt starts in a worktree of the commit its source started at (ADR 1192g)', () => {
  let store: EventStore;
  const drivers: Driver[] = [];
  // Two repositories, so a worktree made in the wrong one shows.
  let api: FakeWorktrees;
  let web: FakeWorktrees;

  const seed = (events: readonly Event[]): void => {
    store.withTransaction((tx) => {
      for (const event of events) tx.append(event);
    });
  };
  const open = async (
    runner: BrewerRunner,
    managers: Partial<Record<'web', FakeWorktrees>> = {},
  ) => {
    const driver = await openDriver({
      store,
      runner,
      recipes,
      clock: () => t0,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      worktrees: [
        { repo: 'acme/api', base: 'main', manager: api },
        { repo: 'acme/web', base: 'main', manager: managers.web ?? web },
      ],
    } satisfies DriverOptions);
    drivers.push(driver);
    return driver;
  };
  const eventsOf = (type: string): Event[] =>
    store
      .eventsAfter(0)
      .map(({ event }) => event)
      .filter((event) => String(event.type) === type);
  const startedOfB1 = () =>
    eventsOf('step.started').filter(
      (event): event is Extract<Event, { type: 'step.started' }> =>
        event.type === 'step.started' && event.batchId === 'b1',
    );
  const proveAttempt = (driver: Driver) =>
    driver.state().batches.get('b1')?.steps.get('prove')?.attempts.get(1);

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    api = fakeWorktrees({ root: join('work', 'api', 'attempts') });
    web = fakeWorktrees({ root: join('work', 'web', 'attempts') });
    seed([...sourceEvents(), ...proveEvents(), ...plainEvents()]);
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
  });

  it("makes its worktree with fromCommit at the source's start commit, in the repository that commit is in", async () => {
    const { runner } = handRunner();
    await (await open(runner)).tick();
    assert.deepStrictEqual(madeFor(web, 'b1'), [{ kind: 'fromCommit', ref: proveRef(1), sha }]);
    assert.deepStrictEqual(madeBy(api), []);
  });

  it('records that worktree and the session in it on the start of the attempt, on a branch of its own', async () => {
    const { runner, started } = handRunner();
    await (await open(runner)).tick();
    const path = join(web.root, ...attemptFolder(proveRef(1)).split('/'));
    const [event] = startedOfB1();
    assert.deepStrictEqual(event?.worktree, {
      repo: 'acme/web',
      path,
      branch: attemptBranch(proveRef(1)),
      commit: sha,
    });
    assert.equal(event?.session?.worktree, path);
    assert.deepStrictEqual(
      started.filter((ref) => ref.batchId === 'b1'),
      [proveRef(1)],
    );
  });

  describe('with a second rule of the list to prove', () => {
    const secondProof = (proposal = 'name-every-constant', attempt = 2): Event[] => [
      eventBuilders['step.scheduled'](proveRef(attempt)),
      proofChosenEvent({ ...proveRef(attempt), proposal, source }),
    ];
    const provesStarted = (started: readonly AttemptRef[]) =>
      started.filter((ref) => ref.batchId === 'b1').map(({ attempt }) => attempt);

    it('starts every prove attempt of the step, side by side (ADR 1192e)', async () => {
      seed(secondProof());
      const { runner, started } = handRunner();
      await (await open(runner)).tick();
      assert.deepStrictEqual(provesStarted(started), [1, 2]);
    });

    it('starts a prove attempt while the attempt of another rule runs from an earlier tick', async () => {
      const { runner, started } = handRunner();
      const driver = await open(runner);
      await driver.tick();
      assert.deepStrictEqual(provesStarted(started), [1]);
      seed(secondProof());
      await driver.tick();
      assert.deepStrictEqual(provesStarted(started), [1, 2]);
    });

    it('starts an earlier prove attempt whose deadline passed while no driver ran, after a later one ended', async () => {
      const at = t0.toISOString();
      const past = '2026-11-10T11:00:00.000Z';
      store.close();
      store = openSqliteEventStore(':memory:');
      const [ordered, chosen, , proof] = proveEvents();
      assert.ok(ordered && chosen && proof);
      seed([
        ...sourceEvents(),
        ordered,
        chosen,
        eventBuilders['step.scheduled']({ ...proveRef(1), deadlineAt: past }),
        proof,
        ...secondProof(),
        eventBuilders['step.started']({ ...proveRef(2), at }),
        eventBuilders['step.finished']({ ...proveRef(2), at }),
      ]);
      const { runner, started } = handRunner();
      await (await open(runner)).tick();
      assert.deepStrictEqual(provesStarted(started), [1]);
    });

    it("goes Stuck at a person's stop while an earlier one runs, after the latest ended", () => {
      const at = t0.toISOString();
      seed([
        ...secondProof(),
        eventBuilders['step.started']({ ...proveRef(1), at }),
        eventBuilders['step.started']({ ...proveRef(2), at }),
        eventBuilders['step.finished']({ ...proveRef(2), at }),
      ]);
      const log = createCommandLog({ store, recipes });
      const stopped = log.issue(
        { kind: 'stop', order: { issue: 100 }, by: 'ada', via: 'terminal', why: 'enough' },
        t0,
      );
      assert.equal(stopped.kind, 'accepted', JSON.stringify(stopped));
      const batch = log.state().batches.get('b1');
      assert.equal(batch?.lane.kind, 'stuck');
      const first = batch?.steps.get('prove')?.attempts.get(1);
      assert.ok(first !== undefined && first.phase !== 'finished' && first.abandoned === true);
    });

    it('holds a prove attempt while an attempt of the same rule still has its lease (I2)', async () => {
      seed(secondProof('poll-needs-a-deadline'));
      store.withTransaction((tx) =>
        tx.putLease({
          attemptKey: attemptKey.encode(proveRef(1)),
          owner: 'another-driver',
          expiresAt: new Date(t0.getTime() + 60_000),
        }),
      );
      const { runner, started } = handRunner();
      await (await open(runner)).tick();
      assert.deepStrictEqual(provesStarted(started), []);
    });
  });

  it('starts the brewer of an attempt that proves nothing in a worktree made by create, as before (regression test)', async () => {
    const { runner } = handRunner();
    await (await open(runner)).tick();
    assert.deepStrictEqual(
      madeFor(web, '77-1').map((call) => call.kind),
      ['create'],
    );
  });

  describe('when the clone does not have the commit and the remote does not give it', () => {
    const goneManager = (): FakeWorktrees => {
      const made = fakeWorktrees({ root: join('work', 'web', 'attempts') });
      return {
        ...made,
        fromCommit: async (ref, at): Promise<StartCommit> => {
          made.calls.push({ kind: 'fromCommit', ref, sha: at });
          return { kind: 'gone' };
        },
      };
    };

    it('starts no brewer for it, and makes no worktree of the base in its place', async () => {
      const gone = goneManager();
      const { runner, started } = handRunner();
      await (await open(runner, { web: gone })).tick();
      assert.ok(!started.some((ref) => ref.batchId === 'b1'), JSON.stringify(started));
      assert.deepStrictEqual(madeFor(gone, 'b1'), [{ kind: 'fromCommit', ref: proveRef(1), sha }]);
      assert.deepStrictEqual(madeBy(api), []);
    });

    it('ends the attempt without a success, with no worktree and no session recorded for it', async () => {
      const gone = goneManager();
      const { runner } = handRunner();
      const driver = await open(runner, { web: gone });
      await driver.tick();
      // It ends because the commit is gone, not for any other reason the driver could end it.
      assert.deepStrictEqual(madeFor(gone, 'b1'), [{ kind: 'fromCommit', ref: proveRef(1), sha }]);
      const attempt = proveAttempt(driver);
      assert.ok(attempt?.phase === 'finished', JSON.stringify(attempt));
      // A commit that is gone stays gone: the attempt fails for good, and its reason names the commit.
      assert.equal(attempt.outcome.kind, 'failed');
      assert.ok(attempt.outcome.kind === 'failed' && !attempt.outcome.retryable);
      assert.ok(
        attempt.outcome.kind === 'failed' && attempt.outcome.reason.includes(sha),
        JSON.stringify(attempt.outcome),
      );
      for (const event of startedOfB1()) {
        assert.equal('worktree' in event, false, JSON.stringify(event));
        assert.equal('session' in event, false, JSON.stringify(event));
      }
    });
  });

  describe('when git cannot give the worktree', () => {
    const failing = (): FakeWorktrees => {
      const made = fakeWorktrees({ root: join('work', 'web', 'attempts') });
      return {
        ...made,
        fromCommit: async (): Promise<StartCommit> => {
          throw new Error('git cannot list the worktrees');
        },
      };
    };

    it('fails the attempt retryably, naming why, and starts no brewer for it', async () => {
      const { runner, started } = handRunner();
      const driver = await open(runner, { web: failing() });
      await driver.tick();
      assert.ok(!started.some((ref) => ref.batchId === 'b1'), JSON.stringify(started));
      const attempt = proveAttempt(driver);
      assert.ok(attempt?.phase === 'finished', JSON.stringify(attempt));
      assert.equal(attempt.outcome.kind, 'failed');
      assert.ok(attempt.outcome.kind === 'failed' && attempt.outcome.retryable);
      assert.match(
        attempt.outcome.kind === 'failed' ? attempt.outcome.reason : '',
        /the attempt could not get its worktree: git cannot list the worktrees/,
      );
    });
  });

  describe('when its manager cannot make a worktree at a commit', () => {
    it('ends the attempt unrun as for a commit that is gone, and starts no brewer', async () => {
      const bare = {
        ...fakeWorktrees({ root: join('work', 'web', 'attempts') }),
        fromCommit: undefined,
      };
      const { runner, started } = handRunner();
      const driver = await open(runner, { web: bare as unknown as FakeWorktrees });
      await driver.tick();
      assert.ok(!started.some((ref) => ref.batchId === 'b1'), JSON.stringify(started));
      const attempt = proveAttempt(driver);
      assert.ok(attempt?.phase === 'finished', JSON.stringify(attempt));
      assert.equal(attempt.outcome.kind, 'failed');
      assert.ok(attempt.outcome.kind === 'failed' && !attempt.outcome.retryable);
    });
  });

  describe('when the attempt it proves ran in no worktree', () => {
    // Batch b2 proves the attempt 2 of the source, which no event records.
    const unsourced = (): Event[] => [
      eventBuilders['batch.ordered']({ batchId: 'b2', order: { issue: 101 } }),
      recipeChosenBy.label({ batchId: 'b2', recipe: 'repitch', reason: 'label' }),
      eventBuilders['step.scheduled']({ batchId: 'b2', stepId: 'prove', attempt: 1 }),
      proofChosenEvent({
        batchId: 'b2',
        stepId: 'prove',
        attempt: 1,
        proposal: 'name-every-constant',
        source: { ...source, attempt: 2 },
      }),
    ];

    it('fails the attempt retryably, naming the source, and makes no worktree for it', async () => {
      seed(unsourced());
      const { runner, started } = handRunner();
      const driver = await open(runner);
      await driver.tick();
      assert.ok(!started.some((ref) => ref.batchId === 'b2'), JSON.stringify(started));
      assert.deepStrictEqual(madeFor(web, 'b2'), []);
      const attempt = driver.state().batches.get('b2')?.steps.get('prove')?.attempts.get(1);
      assert.ok(attempt?.phase === 'finished', JSON.stringify(attempt));
      assert.equal(attempt.outcome.kind, 'failed');
      assert.ok(attempt.outcome.kind === 'failed' && attempt.outcome.retryable);
      assert.match(
        attempt.outcome.kind === 'failed' ? attempt.outcome.reason : '',
        /taste#2 of batch 908-1 ran in no worktree/,
      );
    });
  });
});
