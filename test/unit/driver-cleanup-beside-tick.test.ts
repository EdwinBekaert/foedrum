// The cleanup of an ended batch's worktrees runs beside the tick, one cleanup at a time, never
// inside the drive (#345): a slow cleanup holds no other batch up. In-memory store, a runner the
// test ends by hand, and a manager whose cleanups a test holds and lets go. A test that holds a
// cleanup asks whether the drive returned by letting a few macrotasks pass, never by a timer.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type AttemptRef, attemptKey } from '../../src/engine/attempt-key.ts';
import type { AttemptEnd, AttemptStart, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import {
  type Driver,
  type DriverNotice,
  type DriverOptions,
  openDriver,
} from '../../src/engine/driver.ts';
import type { EventStore, LoopPart } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { type FakeWorktrees, fakeWorktrees } from '../helpers/fake-worktrees.ts';
import {
  failedCheck,
  firstHead,
  fixPullRequest,
  orderedWith,
  pushed,
  scheduled,
  step,
} from '../helpers/open-pull-request.ts';

const t0 = new Date('2026-12-12T12:00:00.000Z');
const recipes = fakeRecipes({
  pint: fakeRecipe({ steps: ['plan', 'implement'] }),
  ale: fakeRecipe({
    steps: ['plan', 'open'],
    actions: { open: 'openPullRequest' },
    routes: { open: { pull_request: 'plan' } },
    pullRequests: [],
  }),
});
const plan = (batchId: string): AttemptRef => ({ batchId, stepId: 'plan', attempt: 1 });
const implement = (batchId: string): AttemptRef => ({ batchId, stepId: 'implement', attempt: 1 });

/** Attempts that run until the test ends them. */
const handRunner = () => {
  const running = new Map<string, (end: AttemptEnd) => void>();
  const started: AttemptRef[] = [];
  const runner: BrewerRunner = {
    start: ({ ref }: AttemptStart) => {
      started.push(ref);
      const key = attemptKey.encode(ref);
      return {
        ended: new Promise<AttemptEnd>((resolve) => running.set(key, resolve)),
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
  const end = (ref: AttemptRef): void => {
    const key = attemptKey.encode(ref);
    const resolve = running.get(key);
    assert.ok(resolve, `${key} runs`);
    running.delete(key);
    resolve({
      ending: { kind: 'succeeded', output: { status: 'done', summary: 'Done', assumptions: [] } },
    });
  };
  return { runner, started, end };
};

/**
 * Whether `work` settled within a few macrotasks: a drive of the real driver passes a macrotask
 * at each of its passes, so a drive that waits for a held cleanup does not settle in them.
 */
const settles = async (work: Promise<unknown>): Promise<boolean> => {
  let settled = false;
  void work.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  for (let turn = 0; turn < 25 && !settled; turn++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  return settled;
};

/**
 * Holds the cleanup of every batch of `manager` (not the start's repair over every batch) until
 * `release`, and says which batches began one and how many ran at once.
 */
const heldCleanups = (manager: FakeWorktrees) => {
  const clean = manager.clean.bind(manager);
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const begun: string[] = [];
  let running = 0;
  let most = 0;
  manager.clean = async (claims, scope) => {
    const batchId = scope?.batchId;
    if (batchId === undefined) return clean(claims, scope);
    begun.push(batchId);
    running++;
    most = Math.max(most, running);
    try {
      await gate;
      return await clean(claims, scope);
    } finally {
      running--;
    }
  };
  return { begun, release: () => release(), most: () => most };
};

describe('openDriver: the cleanup of an ended batch runs beside the tick (#345)', () => {
  let store: EventStore;
  let now: Date;
  let intake: CommandLog;
  let notices: DriverNotice[];
  const drivers: Driver[] = [];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    now = t0;
    intake = createCommandLog({ store, recipes });
    notices = [];
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
  });

  const order = (batchId: string): void => {
    const issue = Number(batchId.slice(1));
    assert.equal(intake.issue({ kind: 'order', batchId, order: { issue } }, now).kind, 'accepted');
    const route = {
      kind: 'route',
      batchId,
      recipe: 'pint',
      reason: 'label',
      source: 'label',
    } as const;
    assert.equal(intake.issue(route, now).kind, 'accepted');
  };
  const cancel = (batchId: string): void => {
    const cancelled = intake.issue({ kind: 'cancel', batchId, by: 'ada', via: 'terminal' }, now);
    assert.equal(cancelled.kind, 'accepted');
  };
  const open = async (options: Partial<DriverOptions> = {}): Promise<Driver> => {
    const driver = await openDriver({
      store,
      runner: handRunner().runner,
      recipes,
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      report: (notice) => notices.push(notice),
      ...options,
    });
    drivers.push(driver);
    return driver;
  };
  const worktreesOf = (manager: FakeWorktrees) => ({
    worktrees: [{ repo: 'acme/app', base: 'origin/main', manager }],
  });
  const cleanedBatches = (): string[] =>
    notices.flatMap((notice) => (notice.kind === 'cleaned' ? [notice.batchId] : []));
  const scopesOf = (manager: FakeWorktrees) => manager.cleans().map(({ scope }) => scope);
  const finishedOf = (batchId: string): string[] =>
    store
      .eventsAfter(0)
      .flatMap(({ event }) =>
        event.type === 'step.finished' && event.batchId === batchId
          ? [`${event.stepId}#${event.attempt}`]
          : [],
      );

  it('returns from the drive while the cleanup runs, and reports it once it settled', async () => {
    const hand = handRunner();
    const manager = fakeWorktrees();
    const held = heldCleanups(manager);
    order('b1');
    const driver = await open({ runner: hand.runner, ...worktreesOf(manager) });
    await driver.drive();
    cancel('b1');
    try {
      assert.ok(await settles(driver.drive()), 'the drive waited for the cleanup');
      assert.deepStrictEqual(held.begun, ['b1']);
      assert.deepStrictEqual(cleanedBatches(), [], 'nothing was cleaned yet');
    } finally {
      held.release();
    }
    await driver.cleaning();
    assert.deepStrictEqual(cleanedBatches(), ['b1']);
    assert.deepStrictEqual(scopesOf(manager), [{}, { batchId: 'b1' }]);
  });

  it('goes on with another batch meanwhile: its attempt that ended is recorded and its next one starts', async () => {
    const hand = handRunner();
    const manager = fakeWorktrees();
    const held = heldCleanups(manager);
    order('b1');
    order('b2');
    const driver = await open({ runner: hand.runner, ...worktreesOf(manager) });
    await driver.drive();
    assert.deepStrictEqual(hand.started, [plan('b1'), plan('b2')]);
    cancel('b1');
    try {
      assert.ok(await settles(driver.drive()), 'the drive that hands b1 over waited');
      assert.deepStrictEqual(held.begun, ['b1']);
      hand.end(plan('b2'));
      assert.ok(await settles(driver.drive()), 'the drive that records the end of b2 waited');
      assert.deepStrictEqual(finishedOf('b2'), ['plan#1']);
      assert.deepStrictEqual(hand.started.at(-1), implement('b2'));
      assert.deepStrictEqual(cleanedBatches(), [], 'b1 is still being cleaned');
    } finally {
      held.release();
    }
    await driver.cleaning();
    assert.deepStrictEqual(cleanedBatches(), ['b1']);
  });

  it('runs one cleanup at a time: the second batch waits until the first one is cleaned', async () => {
    const hand = handRunner();
    const manager = fakeWorktrees();
    const held = heldCleanups(manager);
    order('b1');
    order('b2');
    const driver = await open({ runner: hand.runner, ...worktreesOf(manager) });
    await driver.drive();
    cancel('b1');
    cancel('b2');
    try {
      assert.ok(await settles(driver.drive()), 'the drive waited for a cleanup');
      assert.ok(await settles(driver.drive()), 'the second drive waited for a cleanup');
      assert.deepStrictEqual(held.begun, ['b1']);
    } finally {
      held.release();
    }
    await driver.cleaning();
    assert.deepStrictEqual(held.begun, ['b1', 'b2']);
    assert.equal(held.most(), 1);
    assert.deepStrictEqual(cleanedBatches(), ['b1', 'b2']);
  });

  it('hands a batch over once: the drives that follow while its cleanup runs start no second one', async () => {
    const hand = handRunner();
    const manager = fakeWorktrees();
    const held = heldCleanups(manager);
    order('b1');
    const driver = await open({ runner: hand.runner, ...worktreesOf(manager) });
    await driver.drive();
    cancel('b1');
    try {
      assert.ok(await settles(driver.drive()));
      assert.ok(await settles(driver.tick()), 'the tick waited for the cleanup');
      assert.ok(await settles(driver.drive()));
      assert.deepStrictEqual(held.begun, ['b1']);
    } finally {
      held.release();
    }
    await driver.cleaning();
  });

  it('cleans a batch again that ended again while its cleanup ran: its attempt ended during the first one', async () => {
    const hand = handRunner();
    const manager = fakeWorktrees();
    const held = heldCleanups(manager);
    order('b1');
    const driver = await open({ runner: hand.runner, ...worktreesOf(manager) });
    await driver.drive();
    cancel('b1');
    try {
      assert.ok(await settles(driver.drive()));
      assert.ok(await settles(driver.tick()), 'the tick waited for the cleanup');
      assert.deepStrictEqual(held.begun, ['b1']);
    } finally {
      held.release();
    }
    await driver.cleaning();
    assert.deepStrictEqual(held.begun, ['b1', 'b1']);
    assert.deepStrictEqual(cleanedBatches(), ['b1', 'b1']);
  });

  it('starts no attempt of a batch sent back from tap while its cleanup runs, until the cleanup ended', async () => {
    const hand = handRunner();
    const manager = fakeWorktrees();
    const held = heldCleanups(manager);
    // The clock of the events below, whose attempts' deadlines lie in October.
    now = new Date('2026-10-15T12:00:00.000Z');
    const seed = (events: Event[]): void => {
      for (const event of events) store.withTransaction((tx) => tx.append(event));
    };
    seed([
      ...orderedWith('b1', 'ale'),
      scheduled('b1', 'plan', 1),
      ...step('b1', 'plan', 1),
      scheduled('b1', 'open', 1),
      pushed('b1', firstHead),
      eventBuilders['effect.applied']({
        key: JSON.stringify(['b1', 'pull_request']),
        result: fixPullRequest,
      }),
    ]);
    const driver = await open({
      runner: hand.runner,
      ...worktreesOf(manager),
      actions: {
        due: () => [],
        target: { find: async () => undefined, apply: async () => null },
        ending: () => ({ kind: 'succeeded', output: { pullRequest: fixPullRequest } }),
      },
    });
    // The pull request opened and the batch is on tap after the driver started: its end is new.
    seed([
      ...step('b1', 'open', 1, { pullRequest: fixPullRequest }),
      eventBuilders['batch.on_tap']({ batchId: 'b1', pullRequests: [fixPullRequest] }),
    ]);
    try {
      assert.ok(await settles(driver.drive()), 'the drive waited for the cleanup');
      assert.deepStrictEqual(held.begun, ['b1'], 'the cleanup of the batch on tap began');
      // A failed check sends the batch back: plan again, while its cleanup is held.
      seed([
        eventBuilders['pull_request.checks_finished']({
          batchId: 'b1',
          pullRequest: fixPullRequest,
          head: firstHead,
          checks: [failedCheck],
        }),
        scheduled('b1', 'plan', 2, {
          from: 'open',
          why: 'pull_request',
          pullRequest: fixPullRequest,
          head: firstHead,
        }),
      ]);
      assert.ok(await settles(driver.drive()), 'the drive waited for the cleanup');
      assert.deepStrictEqual(hand.started, [], 'its new attempt would be in the cleanup’s scope');
    } finally {
      held.release();
    }
    await driver.cleaning();
    await driver.drive();
    assert.deepStrictEqual(hand.started, [{ batchId: 'b1', stepId: 'plan', attempt: 2 }]);
  });

  it('says a cleanup whose lease read throws as the failing cleanup of its batch, and cleans it at a later drive', async () => {
    const manager = fakeWorktrees();
    // The second read of the leases in a drive is the cleanup's first, of the ended batch. A
    // manager's own throw never gets here: createWorktreeCleanup turns it into a failed line.
    let reads = Number.NEGATIVE_INFINITY;
    let throws = true;
    const faulty: EventStore = {
      ...store,
      currentLeases: (when) => {
        if (throws && ++reads === 2) throw new Error('lease read failed');
        return store.currentLeases(when);
      },
    };
    order('b1');
    const driver = await open({ store: faulty, ...worktreesOf(manager) });
    cancel('b1');
    reads = 0;
    await driver.drive();
    await driver.cleaning();
    assert.deepStrictEqual(
      notices.flatMap((notice) =>
        notice.kind === 'batch_failed'
          ? [{ batchId: notice.batchId, pass: notice.pass, said: String(notice.error) }]
          : [],
      ),
      [{ batchId: 'b1', pass: 'cleanup', said: 'Error: lease read failed' }],
    );
    assert.deepStrictEqual(cleanedBatches(), []);
    assert.deepStrictEqual(scopesOf(manager), [{}]);
    throws = false;
    await driver.drive();
    await driver.cleaning();
    assert.deepStrictEqual(cleanedBatches(), ['b1']);
    assert.deepStrictEqual(scopesOf(manager), [{}, { batchId: 'b1' }]);
  });

  it('times a cleanup as a part of its own, with its batch and the time the cleanup took', async () => {
    const hand = handRunner();
    const manager = fakeWorktrees();
    const clean = manager.clean.bind(manager);
    manager.clean = async (claims, scope) => {
      if (scope?.batchId !== undefined) now = new Date(now.getTime() + 7_000);
      return clean(claims, scope);
    };
    const parts: LoopPart[] = [];
    order('b1');
    const driver = await open({
      runner: hand.runner,
      ...worktreesOf(manager),
      timed: (part) => parts.push(part),
    });
    await driver.drive();
    cancel('b1');
    await driver.drive();
    await driver.cleaning();
    assert.deepStrictEqual(
      parts.filter(({ part }) => part === 'cleanup'),
      [{ part: 'cleanup', batchId: 'b1', ms: 7_000 }],
    );
  });

  it('cleans the worktrees of an ended batch whose cleanup a stopped driver cut off, at the next start: regression test', async () => {
    const hand = handRunner();
    const cut = fakeWorktrees();
    const held = heldCleanups(cut);
    order('b1');
    const first = await open({ runner: hand.runner, ...worktreesOf(cut) });
    await first.drive();
    cancel('b1');
    try {
      await settles(first.drive());
      assert.deepStrictEqual(held.begun, ['b1']);
      // The process stops with the cleanup under way, which never ends.
      first.close();
      drivers.splice(0);
      const next = fakeWorktrees();
      await open({ runner: handRunner().runner, ...worktreesOf(next) });
      assert.deepStrictEqual(
        next.cleans().map(({ claims, scope }) => [scope, [...claims.batches]]),
        [[{}, [['b1', 'ended']]]],
      );
    } finally {
      held.release();
    }
  });
});
