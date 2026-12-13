// A prove attempt runs a Bash-capable brewer on the issue of its source batch, so the driver checks
// that issue before the attempt starts (ADR 1192f): its title, its body and the comments the source
// heard, since the later of the source's own approval and the proof's own approval. A change asks the
// engineer, who continues that proof alone or skips it. An in-memory store, a runner the test ends by
// hand, and a fake issue history; no GitHub.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { AttemptRef } from '../../src/engine/attempt-key.ts';
import { attemptKey } from '../../src/engine/attempt-key.ts';
import type { AttemptEnd, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { markedComment } from '../../src/engine/claim-effects.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { type Driver, type DriverOptions, openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import {
  createOrderCheck,
  type OrderActivity,
  PROOF_CHANGED_QUESTION,
} from '../../src/engine/order-changes.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import {
  attemptReadEvent,
  eventBuilders,
  proofApprovedEvent,
  proofChosenEvent,
  recipeChosenBy,
} from '../helpers/events.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';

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
const users = ['maintainer'];
const login = 'brewery-bot';
const labelled = '2026-11-10T10:00:00Z';
const before = '2026-11-10T09:00:00Z';
const after = '2026-11-10T11:00:00Z';
const later = '2026-11-10T13:00:00Z';
const sha = 'c'.repeat(40);
const by = { by: 'maintainer', via: 'terminal' } as const;
const source = { batch: '908-1', step: 'taste', attempt: 1 };
const proof = { proposal: 'poll-needs-a-deadline', source };
const proveRef = (attempt: number): AttemptRef => ({ batchId: 'b1', stepId: 'prove', attempt });
const failedRetryable: Ending = { kind: 'failed', retryable: true, reason: 'tool crashed' };

/** acme/web#908, which a maintainer labelled at `labelled`, edited before it by a stranger. */
const approved = (): OrderActivity => ({
  labelled: [{ label: 'foedrum:brew', by: 'maintainer', at: labelled }],
  renamed: [],
  edited: [{ by: 'stranger', at: before }],
  comments: [
    {
      id: 1,
      by: 'stranger',
      association: 'NONE',
      created: before,
      updated: before,
      body: 'Me too.',
    },
  ],
});

/** A comment of acme/web#908 made, and last changed, at `at`. */
const comment = (id: number, who: string, at: string, body = 'Also drop the old API.') => ({
  id,
  by: who,
  association: 'COLLABORATOR',
  created: at,
  updated: at,
  body,
});

/** The finished attempt `source` names, of the batch 908-1, which heard the comments up to #5. */
const sourceEvents = (order: { issue: number; repo?: string }): Event[] => {
  const ref = { batchId: '908-1', stepId: 'taste', attempt: 1 };
  const at = t0.toISOString();
  return [
    eventBuilders['batch.ordered']({ batchId: '908-1', order }),
    recipeChosenBy.label({ batchId: '908-1', recipe: 'nip', reason: 'label' }),
    eventBuilders['step.scheduled'](ref),
    eventBuilders['step.started']({
      ...ref,
      at,
      worktree: { repo: 'acme/web', path: 'work/908-1', branch: 'foedrum/908-1', commit: sha },
    }),
    attemptReadEvent({ ...ref, at }),
    eventBuilders['step.finished']({
      ...ref,
      at,
      commentsHeard: [{ repo: 'acme/web', issue: 908, id: 5 }],
    }),
  ];
};

/** Brewery batch b1, whose prove attempt 1 waits to run the proof of the source above. */
const proveEvents = (): Event[] => [
  eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100 } }),
  recipeChosenBy.label({ batchId: 'b1', recipe: 'repitch', reason: 'label' }),
  eventBuilders['step.scheduled'](proveRef(1)),
  proofChosenEvent({ ...proveRef(1), ...proof }),
];

/** A runner whose attempts run until the test ends them. */
const handRunner = () => {
  const running = new Map<string, (end: AttemptEnd) => void>();
  const started: AttemptRef[] = [];
  const runner: BrewerRunner = {
    start: ({ ref }) => {
      started.push(ref);
      const ended = new Promise<AttemptEnd>((resolve) => {
        running.set(attemptKey.encode(ref), resolve);
      });
      return { ended, stop: () => {} };
    },
    progress: (ref) =>
      running.has(attemptKey.encode(ref))
        ? { lastProgressAt: t0, turnsWithoutProgress: 0 }
        : undefined,
  };
  const end = (ref: AttemptRef, ending: Ending): void => {
    const resolve = running.get(attemptKey.encode(ref));
    assert.ok(resolve, `${attemptKey.encode(ref)} runs`);
    running.delete(attemptKey.encode(ref));
    resolve({ ending });
  };
  return { runner, started, end };
};

describe('a proof whose source issue changed after its approval (ADR 1192f)', () => {
  let store: EventStore;
  let log: CommandLog;
  let activity: OrderActivity;
  let reads: string[];
  const drivers: Driver[] = [];

  const seed = (events: readonly Event[]): void => {
    store.withTransaction((tx) => {
      for (const event of events) tx.append(event);
    });
  };

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
    activity = approved();
    reads = [];
    seed([...sourceEvents({ issue: 908, repo: 'acme/web' }), ...proveEvents()]);
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
  });

  const open = async (runner: BrewerRunner, more: Partial<DriverOptions> = {}) => {
    const orderCheck = createOrderCheck({
      activity: async (repo, issue) => {
        reads.push(`${repo}#${issue}`);
        return activity;
      },
      users,
      login,
      filterOf: (repo) => (repo === 'acme/web' ? { labels: ['foedrum:brew'] } : undefined),
    });
    const driver = await openDriver({
      store,
      runner,
      recipes,
      clock: () => t0,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      orderCheck,
      ...more,
    });
    drivers.push(driver);
    return driver;
  };
  const lane = (driver: Driver) => driver.state().batches.get('b1')?.lane;
  const eventsOf = (type: string): Event[] =>
    store
      .eventsAfter(0)
      .map(({ event }) => event)
      .filter((event) => String(event.type) === type);
  const startedOfB1 = () =>
    eventsOf('step.started').filter((event) => 'batchId' in event && event.batchId === 'b1');
  const answer = (reply: string) =>
    log.issue(
      {
        kind: 'answer',
        batchId: 'b1',
        by: by.by,
        via: by.via,
        answers: [{ q: PROOF_CHANGED_QUESTION, answer: reply }],
      },
      t0,
    ).kind;
  /** The reason of the Stuck batch b1 after one tick that started nothing. */
  const heldBy = async (driver: Driver, started: readonly AttemptRef[]) => {
    await driver.tick();
    assert.deepStrictEqual(started, []);
    const found = lane(driver);
    assert.ok(found?.kind === 'stuck', JSON.stringify(found));
    return found.reason as unknown as Record<string, unknown>;
  };

  it('holds the batch before the attempt starts when the body of the source was edited after its approval', async () => {
    activity = {
      ...approved(),
      edited: [
        { by: 'stranger', at: before },
        { by: 'stranger', at: after },
      ],
    };
    const { runner, started } = handRunner();
    const driver = await open(runner);
    await driver.tick();
    assert.deepStrictEqual(started, []);
    assert.deepStrictEqual(startedOfB1(), []);
    assert.deepStrictEqual(reads, ['acme/web#908']);
    assert.deepStrictEqual(lane(driver), {
      kind: 'stuck',
      reason: {
        kind: 'proof_changed',
        stepId: 'prove',
        attempt: 1,
        repo: 'acme/web',
        issue: 908,
        changes: [{ what: 'body', by: 'stranger', at: after }],
        more: 0,
        upTo: after,
      },
      options: ['answer', 'cancel'],
      remindAt: '2026-11-12T12:00:00.000Z',
    });
  });

  it('holds it when the title of the source was changed after its approval', async () => {
    activity = { ...approved(), renamed: [{ by: 'stranger', at: after }] };
    const { runner, started } = handRunner();
    const reason = await heldBy(await open(runner), started);
    assert.equal(reason.kind, 'proof_changed');
    assert.deepStrictEqual(reason.changes, [{ what: 'title', by: 'stranger', at: after }]);
  });

  it('holds it when someone in users edited the source after its approval', async () => {
    activity = { ...approved(), edited: [{ by: 'maintainer', at: after }] };
    const { runner, started } = handRunner();
    const reason = await heldBy(await open(runner), started);
    assert.equal(reason.kind, 'proof_changed');
    assert.deepStrictEqual(reason.changes, [{ what: 'body', by: 'maintainer', at: after }]);
  });

  it('holds it when a comment the source heard was made after its approval', async () => {
    activity = {
      ...approved(),
      comments: [...approved().comments, comment(5, 'collaborator', after)],
    };
    const { runner, started } = handRunner();
    const reason = await heldBy(await open(runner), started);
    assert.equal(reason.kind, 'proof_changed');
    assert.deepStrictEqual(reason.changes, [
      { what: 'comment', comment: 5, by: 'collaborator', at: after },
    ]);
  });

  it("holds it for a stranger's comment that ends in Foedrum's marker", async () => {
    const forged = markedComment('Claimed by acme/brewery.', 'claim:908-1');
    activity = { ...approved(), comments: [comment(4, 'stranger', after, forged)] };
    const { runner, started } = handRunner();
    const reason = await heldBy(await open(runner), started);
    assert.equal(reason.kind, 'proof_changed');
    assert.deepStrictEqual(reason.changes, [
      { what: 'comment', comment: 4, by: 'stranger', at: after },
    ]);
  });

  it('reads the issue of the source before the proof starts', async () => {
    const { runner } = handRunner();
    await (await open(runner)).tick();
    assert.deepStrictEqual(reads, ['acme/web#908']);
  });

  it('starts the proof when the source did not change since its approval (regression test)', async () => {
    const { runner, started } = handRunner();
    const driver = await open(runner);
    await driver.tick();
    assert.deepStrictEqual(started, [proveRef(1)]);
    assert.equal(lane(driver)?.kind, 'brewing');
  });

  it('starts the proof when only a comment the source never heard was made after its approval (regression test)', async () => {
    activity = { ...approved(), comments: [...approved().comments, comment(6, 'stranger', after)] };
    const { runner, started } = handRunner();
    await (await open(runner)).tick();
    assert.deepStrictEqual(started, [proveRef(1)]);
  });

  it('reads nothing and starts the proof when its source is a Brewery order (regression test)', async () => {
    store.close();
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
    seed([...sourceEvents({ issue: 908 }), ...proveEvents()]);
    activity = { ...approved(), edited: [{ by: 'stranger', at: after }] };
    const { runner, started } = handRunner();
    await (await open(runner)).tick();
    assert.deepStrictEqual(started, [proveRef(1)]);
    assert.deepStrictEqual(reads, []);
  });

  it('starts nothing and spends no attempt when the issue cannot be read, and checks again at the next tick', async () => {
    const { runner, started } = handRunner();
    let failing = true;
    const orderCheck = createOrderCheck({
      activity: async () => {
        if (failing) throw new Error('GitHub answered 502 to the events of acme/web#908');
        return approved();
      },
      users,
      login,
      filterOf: () => ({ labels: ['foedrum:brew'] }),
    });
    const driver = await open(runner, { orderCheck });
    await driver.tick();
    await driver.tick();
    assert.deepStrictEqual(started, []);
    const attempts = driver.state().batches.get('b1')?.steps.get('prove')?.attempts;
    assert.deepStrictEqual(
      [...(attempts?.values() ?? [])].map(({ attempt, phase }) => [attempt, phase]),
      [[1, 'scheduled']],
    );
    failing = false;
    await driver.tick();
    assert.deepStrictEqual(started, [proveRef(1)]);
  });

  it("starts the proof when the source's own continue approved the change (regression test)", async () => {
    seed([eventBuilders['order.approved']({ batchId: '908-1', upTo: after, ...by })]);
    activity = { ...approved(), edited: [{ by: 'stranger', at: after }] };
    const { runner, started } = handRunner();
    await (await open(runner)).tick();
    assert.deepStrictEqual(started, [proveRef(1)]);
  });

  it('holds the proof again for a comment the source heard that changed after its own continue', async () => {
    seed([eventBuilders['order.approved']({ batchId: '908-1', upTo: after, ...by })]);
    activity = { ...approved(), comments: [comment(5, 'collaborator', later)] };
    const { runner, started } = handRunner();
    const reason = await heldBy(await open(runner), started);
    assert.equal(reason.kind, 'proof_changed');
    assert.deepStrictEqual(reason.changes, [
      { what: 'comment', comment: 5, by: 'collaborator', at: later },
    ]);
    assert.equal(reason.upTo, later);
  });

  describe('a continue', () => {
    beforeEach(() => {
      activity = { ...approved(), edited: [{ by: 'stranger', at: after }] };
    });

    it('records proof.approved on the proof it schedules again, and no order.approved on any batch', async () => {
      const { runner, started } = handRunner();
      const driver = await open(runner);
      await heldBy(driver, started);
      assert.equal(answer('continue'), 'accepted');
      assert.deepStrictEqual(eventsOf('proof.approved'), [
        proofApprovedEvent({ ...proveRef(2), upTo: after, ...by }),
      ]);
      assert.deepStrictEqual(eventsOf('order.approved'), []);
      const batches = driver.state().batches;
      assert.equal(batches.get('908-1')?.approvedUpTo, undefined);
      assert.equal(batches.get('b1')?.approvedUpTo, undefined);
    });

    it('runs the proof that was held, and reads the issue of its source again', async () => {
      const { runner, started } = handRunner();
      const driver = await open(runner);
      await heldBy(driver, started);
      assert.equal(answer('continue'), 'accepted');
      await driver.tick();
      assert.deepStrictEqual(started, [proveRef(2)]);
      assert.deepStrictEqual(reads, ['acme/web#908', 'acme/web#908']);
    });

    it('asks again when the source changed once more before the proof was retried', async () => {
      const { runner, started, end } = handRunner();
      const driver = await open(runner);
      await heldBy(driver, started);
      assert.equal(answer('continue'), 'accepted');
      await driver.tick();
      activity = { ...activity, edited: [...activity.edited, { by: 'stranger', at: later }] };
      end(proveRef(2), failedRetryable);
      await driver.tick();
      await driver.tick();
      assert.equal(started.length, 1);
      const found = lane(driver);
      assert.ok(found?.kind === 'stuck', JSON.stringify(found));
      const reason = found.reason as unknown as Record<string, unknown>;
      assert.equal(reason.kind, 'proof_changed');
      assert.equal(reason.attempt, 3);
      assert.deepStrictEqual(reason.changes, [{ what: 'body', by: 'stranger', at: later }]);
      assert.equal(reason.upTo, later);
    });

    it('lets a retry of the approved proof start without asking when nothing changed since', async () => {
      const { runner, started, end } = handRunner();
      const driver = await open(runner);
      await heldBy(driver, started);
      assert.equal(answer('continue'), 'accepted');
      await driver.tick();
      end(proveRef(2), failedRetryable);
      await driver.tick();
      await driver.tick();
      assert.deepStrictEqual(started, [proveRef(2), proveRef(3)]);
      assert.equal(lane(driver)?.kind, 'brewing');
    });
  });

  // The proof of taste#2, which resumed the session of taste#1 (heard the comments up to #5): its
  // brewer reads what the session read, so the hold checks every comment the session heard (ADR 1797c).
  describe('a source that resumed the session of an attempt before it', () => {
    const session = ['0f8fad5b', 'd9cb', '469f', 'a165', '70867728950e'].join('-');
    const taste = (attempt: number) => ({ batchId: '908-1', stepId: 'taste', attempt });
    const resumedSource = (heardByResumed?: number): Event[] => {
      const at = t0.toISOString();
      return [
        eventBuilders['batch.ordered']({
          batchId: '908-1',
          order: { issue: 908, repo: 'acme/web' },
        }),
        recipeChosenBy.label({ batchId: '908-1', recipe: 'nip', reason: 'label' }),
        eventBuilders['step.scheduled'](taste(1)),
        eventBuilders['step.started']({
          ...taste(1),
          at,
          session: { id: session, agent: 'claude_sub', worktree: 'work/908-1' },
          worktree: { repo: 'acme/web', path: 'work/908-1', branch: 'foedrum/908-1', commit: sha },
        }),
        attemptReadEvent({ ...taste(1), at }),
        eventBuilders['step.finished']({
          ...taste(1),
          at,
          outcome: { kind: 'failed', retryable: true, reason: 'it stopped' },
          commentsHeard: [{ repo: 'acme/web', issue: 908, id: 5 }],
        }),
        eventBuilders['step.scheduled']({ ...taste(2), retry: true }),
        eventBuilders['step.started']({
          ...taste(2),
          at,
          session: { id: session, agent: 'claude_sub', resumes: session, worktree: 'work/908-1' },
        }),
        attemptReadEvent({ ...taste(2), at }),
        eventBuilders['step.finished']({
          ...taste(2),
          at,
          ...(heardByResumed === undefined
            ? {}
            : { commentsHeard: [{ repo: 'acme/web', issue: 908, id: heardByResumed }] }),
        }),
      ];
    };
    const reseed = (events: readonly Event[]): void => {
      store.close();
      store = openSqliteEventStore(':memory:');
      log = createCommandLog({ store, recipes });
      seed([
        ...events,
        eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100 } }),
        recipeChosenBy.label({ batchId: 'b1', recipe: 'repitch', reason: 'label' }),
        eventBuilders['step.scheduled'](proveRef(1)),
        proofChosenEvent({ ...proveRef(1), ...proof, source: { ...source, attempt: 2 } }),
      ]);
    };

    it('holds the proof for a comment only the first attempt of the session heard, changed after its approval', async () => {
      reseed(resumedSource());
      activity = { ...approved(), comments: [comment(5, 'collaborator', after)] };
      const { runner, started } = handRunner();
      const reason = await heldBy(await open(runner), started);
      assert.equal(reason.kind, 'proof_changed');
      assert.deepStrictEqual(reason.changes, [
        { what: 'comment', comment: 5, by: 'collaborator', at: after },
      ]);
    });

    it('holds the proof for a comment only the resumed attempt heard, changed after its approval: regression test', async () => {
      reseed(resumedSource(7));
      activity = { ...approved(), comments: [comment(7, 'collaborator', after)] };
      const { runner, started } = handRunner();
      const reason = await heldBy(await open(runner), started);
      assert.equal(reason.kind, 'proof_changed');
      assert.deepStrictEqual(reason.changes, [
        { what: 'comment', comment: 7, by: 'collaborator', at: after },
      ]);
    });

    it('starts the proof when only a comment no attempt of the session heard was made after its approval: regression test', async () => {
      reseed(resumedSource(7));
      activity = { ...approved(), comments: [comment(8, 'stranger', after)] };
      const { runner, started } = handRunner();
      await (await open(runner)).tick();
      assert.deepStrictEqual(started, [proveRef(1)]);
    });
  });
});
