// A resumed start fetched nothing, so its base merge still fetches the base through the push (#345):
// only the start whose worktree `create` made reads the tip that fetch left in the clone. A fix
// that a conflict sent back starts fresh and then, as a retry, resumes its session. In-memory store,
// a runner the test ends by hand, and fakes of the manager and the merge that record what is asked.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type AttemptRef, attemptKey } from '../../src/engine/attempt-key.ts';
import { type BaseMerge, baseMergeKey } from '../../src/engine/base-merge.ts';
import type { AttemptEnd, AttemptStart, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { type Driver, openDriver } from '../../src/engine/driver.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { FAKE_COMMIT, fakeWorktrees } from '../helpers/fake-worktrees.ts';

const t0 = new Date('2026-12-12T12:00:00.000Z');
const at = t0.toISOString();
const BASE = 'b'.repeat(40);
const CLONE_TIP = 'd'.repeat(40);
const MERGED = 'c'.repeat(40);
const HEAD = 'e'.repeat(40);
const PULL = 'https://github.com/acme/app/pull/3';
const SESSION = '0f8fad5b-d9cb-469f-a165-708677289500';
const fix: AttemptRef = { batchId: 'b1', stepId: 'implement', attempt: 2 };
const retry: AttemptRef = { ...fix, attempt: 3 };
const recipes = fakeRecipes({
  nip: fakeRecipe({
    steps: ['implement', 'green', 'open'],
    actions: { open: 'openPullRequest' },
    merges: ['green'],
    pullRequests: [],
    maxAttempts: 3,
  }),
});
const succeeded: Ending = {
  kind: 'succeeded',
  output: { status: 'done', summary: 'Done', assumptions: [] },
};

describe('openDriver: a resumed start merges the base it fetches through the push (#345)', () => {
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

  const append = (event: Event): void => {
    store.withTransaction((tx) => tx.append(event));
  };

  /** Nip's batch on tap with its pull request, sent back to implement by a conflict with the base. */
  const sentBack = (): void => {
    intake.issue({ kind: 'order', batchId: 'b1', order: { issue: 1 } }, t0);
    const route = { kind: 'route', batchId: 'b1', recipe: 'nip', reason: 'label' } as const;
    intake.issue({ ...route, source: 'label' }, t0);
    for (const stepId of ['implement', 'green', 'open']) {
      const ref = { batchId: 'b1', stepId, attempt: 1 };
      const started = eventBuilders['step.started']({ at, ...ref });
      intake.issue({ kind: 'record', event: started }, t0);
      if (stepId === 'open') {
        const push = { branch: 'foedrum/b1/acme.app', commit: HEAD, from: 'start' };
        for (const [effect, result] of [
          ['push', push],
          ['pull_request', PULL],
        ] as const) {
          const key = effectKey.encode({ batchId: 'b1', effect });
          const event = eventBuilders['effect.applied']({ key, result });
          intake.issue({ kind: 'record', event }, t0);
        }
      }
      intake.issue({ kind: 'finish', ...ref, ending: succeeded }, t0);
    }
    const route2 = {
      from: 'open',
      why: 'pull_request',
      pullRequest: PULL,
      head: HEAD,
      cause: 'conflict',
      tip: BASE,
    } as const;
    const deadlineAt = '2026-12-12T13:00:00.000Z';
    append(eventBuilders['step.scheduled']({ ...fix, deadlineAt, route: route2 }));
  };

  it('reads the tip of the clone for the fix that starts fresh, and fetches the base for its retry that resumes', async () => {
    sentBack();
    const asked: string[] = [];
    const manager = fakeWorktrees({
      baseTip: () => {
        asked.push('clone');
        return CLONE_TIP;
      },
    });
    const calls: string[] = [];
    let head = FAKE_COMMIT;
    const merge: BaseMerge = {
      base: 'main',
      push: {
        baseTip: async () => {
          calls.push('fetch');
          return BASE;
        },
        isAncestor: async (commit, of) => commit === of,
      },
      worktree: {
        head: async () => head,
        parents: async (_path, commit) => (commit === MERGED ? [FAKE_COMMIT, CLONE_TIP] : []),
        abort: async () => {},
        pending: async () => undefined,
        dirty: async () => false,
        merge: async (_path, commit) => {
          calls.push(`merge ${commit}`);
          head = MERGED;
          return { kind: 'merged', commit: MERGED };
        },
      },
    };
    const running = new Map<string, (end: AttemptEnd) => void>();
    const runner: BrewerRunner = {
      start: ({ ref }: AttemptStart) => ({
        ended: new Promise<AttemptEnd>((resolve) => running.set(attemptKey.encode(ref), resolve)),
        stop: () => {},
      }),
      progress: () => undefined,
    };
    const driver = await openDriver({
      store,
      runner,
      recipes,
      clock: () => t0,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      sessionId: () => SESSION,
      resumes: () => true,
      worktrees: [{ repo: 'acme/app', base: 'origin/main', manager, merge }],
    });
    drivers.push(driver);
    await driver.drive();
    assert.deepStrictEqual(calls, [`merge ${CLONE_TIP}`]);
    // The fix crashed with its session: its retry resumes it in the worktree made again.
    const resolve = running.get(attemptKey.encode(fix));
    assert.ok(resolve, 'the fix runs');
    const init = { sessionId: SESSION, model: 'claude-sonnet-5-5', claudeVersion: '2.1.301' };
    resolve({
      ending: { kind: 'failed', retryable: true, reason: 'claude crashed' },
      session: init,
    });
    await driver.drive();
    assert.ok(running.has(attemptKey.encode(retry)), 'the retry runs');
    assert.deepStrictEqual(asked, ['clone']);
    // The push's fetch, which the resumed start needs, gave the tip the merge took.
    assert.ok(calls.includes('fetch'), calls.join(', '));
    assert.equal(calls.at(-1), `merge ${BASE}`);
    assert.deepStrictEqual(driver.state().effects.get(effectKey.encode(baseMergeKey(retry))), {
      base: BASE,
      merged: MERGED,
    });
  });
});
