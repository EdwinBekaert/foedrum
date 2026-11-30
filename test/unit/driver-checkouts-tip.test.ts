// The tip a succeeded attempt records when it finishes (ADR 0478), for an attempt of a Brewery
// order in a Brewery of several repositories: it runs in a folder of checkouts, which has no branch
// to read (ADR 0301), so it records none and still finishes.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type AttemptRef, attemptKey } from '../../src/engine/attempt-key.ts';
import type { AttemptEnd, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import { type Driver, openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';

const now = new Date('2026-11-29T12:00:00.000Z');
const recipes = fakeRecipes({ half: fakeRecipe({ steps: ['plan'] }) });
const plan: AttemptRef = { batchId: 'b1', stepId: 'plan', attempt: 1 };

describe('the tip of a succeeded attempt in a Brewery of several repositories (ADR 0478)', () => {
  let store: EventStore;
  let intake: CommandLog;
  let driver: Driver | undefined;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    intake = createCommandLog({ store, recipes });
  });
  afterEach(() => {
    driver?.close();
    store.close();
  });

  it("finishes a Brewery order's plan attempt, which ran in a folder of checkouts, with no tip", async () => {
    assert.equal(
      intake.issue({ kind: 'order', batchId: 'b1', order: { issue: 1 } }, now).kind,
      'accepted',
    );
    const route = { kind: 'route', batchId: 'b1', recipe: 'half', reason: 'label' } as const;
    assert.equal(intake.issue({ ...route, source: 'label' }, now).kind, 'accepted');
    let end: ((end: AttemptEnd) => void) | undefined;
    const runner: BrewerRunner = {
      start: () => ({
        ended: new Promise<AttemptEnd>((resolve) => {
          end = resolve;
        }),
        stop: () => {},
      }),
      progress: () => ({ lastProgressAt: now, turnsWithoutProgress: 0 }),
    };
    const app = fakeWorktrees({ root: 'app-attempts' });
    const web = fakeWorktrees({ root: 'web-attempts' });
    driver = await openDriver({
      store,
      runner,
      recipes,
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      reads: ({ stepId }) => stepId === 'plan',
      worktrees: [
        { repo: 'acme/app', base: 'origin/main', manager: app },
        { repo: 'acme/web', base: 'origin/develop', manager: web },
      ],
    });
    await driver.drive();
    assert.ok(end, `${attemptKey.encode(plan)} runs`);
    end({
      ending: { kind: 'succeeded', output: { status: 'done', summary: 'Done', assumptions: [] } },
    });
    await driver.drive();
    const finished = store
      .eventsAfter(0)
      .flatMap(({ event }) => (event.type === 'step.finished' ? [event] : []));
    assert.deepStrictEqual(
      finished.map(({ stepId, attempt, outcome, tip }) => [stepId, attempt, outcome.kind, tip]),
      [['plan', 1, 'succeeded', undefined]],
    );
  });
});
