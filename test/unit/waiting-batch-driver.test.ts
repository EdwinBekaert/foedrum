// What the driver does for a batch that waits for its files beside saying so: an end it reaches
// while it waits, and a failure it had before. An in-memory store and fakes; no process starts.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import {
  type Driver,
  type DriverNotice,
  type DriverOptions,
  openDriver,
} from '../../src/engine/driver.ts';
import { combineEffects } from '../../src/engine/effects.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { preExistingIssueEffects } from '../../src/engine/pre-existing-issues.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { statusEffects } from '../../src/engine/status-comment.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { shownComment } from '../helpers/shown-comment.ts';

const brewery = 'alice/brewery';
const pullRequest = 'https://github.com/acme/web/pull/31';
const now = new Date('2026-11-08T09:00:00.000Z');
const recipes = fakeRecipes({
  secured: fakeRecipe({
    steps: ['implement', 'taste'],
    pullRequests: [pullRequest],
    lenses: { taste: ['diff/security'] },
  }),
});

describe('a batch that waits for its files', () => {
  let store: EventStore;
  let log: CommandLog;
  const drivers: Driver[] = [];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
  });

  const accept = (command: Parameters<CommandLog['issue']>[0]): void => {
    const decision = log.issue(command, now);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  const order = (batchId: string, issue: number): void => {
    accept({ kind: 'order', batchId, order: { issue } });
    accept({ kind: 'route', batchId, recipe: 'secured', reason: 'label', source: 'label' });
  };
  const run = (stepId: string, output: Extract<Ending, { kind: 'succeeded' }>['output']): void => {
    const ref = { batchId: '12-1', stepId, attempt: 1 };
    const worktree = { repo: 'acme/web', path: '/w', branch: stepId, commit: 'c'.repeat(40) };
    const at = now.toISOString();
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({ at, ...ref, worktree }),
    });
    accept({ kind: 'finish', ...ref, ending: { kind: 'succeeded', output } });
  };
  const open = async (options: Partial<DriverOptions>): Promise<Driver> => {
    const driver = await openDriver({
      store,
      runner: { start: () => assert.fail('no attempt starts'), progress: () => undefined },
      recipes,
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      ...options,
    });
    drivers.push(driver);
    return driver;
  };

  it('opens the issues its end calls for once read, its comment showing no end before', async () => {
    order('12-1', 12);
    run('implement', { status: 'done', summary: 'Done', assumptions: [] });
    run('taste', {
      status: 'done',
      summary: 'Tasted',
      assumptions: [],
      verdict: 'approve',
      findings: [
        {
          lens: 'diff/security',
          file: 'src/old.ts',
          line: 9,
          severity: 'minor',
          why: 'The retry loop sleeps without a jitter',
          introduced: false,
          confidence: 0.5,
        },
      ],
    });
    let waits = true;
    const issues: string[] = [];
    const { comments, shown } = shownComment();
    const status = statusEffects({
      brewery,
      comments,
      recipes,
      clock: () => now,
      unread: () => (waits ? { commit: '3'.repeat(40), why: 'no such clone' } : undefined),
    });
    const preExisting = preExistingIssueEffects({
      brewery,
      recipes,
      host: {
        findIssue: async () => undefined,
        openIssue: async (title) => {
          issues.push(title);
          return { number: 40, id: 4000 };
        },
        createLabel: async () => undefined,
      },
    });
    const driver = await open({
      holds: () => !waits,
      effects: combineEffects(preExisting, status),
      waiting: { waits: () => waits, effects: status },
    });
    await driver.applyEffects();
    const before = shown();
    assert.match(before, /cannot be read: no such clone/);

    accept({
      kind: 'record',
      event: eventBuilders['pull_request.ended']({
        batchId: '12-1',
        pullRequest,
        state: 'merged',
      }),
    });
    await driver.applyEffects();
    assert.equal(shown(), before);
    assert.deepStrictEqual(issues, []);

    waits = false;
    await driver.applyEffects();
    assert.deepStrictEqual(issues, ['Pre-existing: diff/security, minor in src/old.ts:9']);
    assert.notEqual(shown(), before);
    assert.doesNotMatch(shown(), /cannot be read/);
  });

  it('is not said to have recovered from a failure by waiting', async () => {
    order('12-1', 12);
    order('13-1', 13);
    let broken = true;
    const notices: DriverNotice[] = [];
    const target = { find: async () => undefined, apply: async () => null };
    const driver = await open({
      effects: {
        due: () => {
          if (broken) throw new Error('the ledger does not read');
          return [];
        },
        target,
      },
      holds: (batchId) => broken || batchId !== '12-1',
      waiting: {
        waits: (batchId) => !broken && batchId === '12-1',
        effects: { due: () => [], target },
      },
      report: (notice) => notices.push(notice),
    });
    await driver.applyEffects();
    broken = false;
    await driver.applyEffects();

    const said = (kind: DriverNotice['kind']) =>
      notices.flatMap((notice) =>
        notice.kind === kind && 'batchId' in notice ? [notice.batchId] : [],
      );
    assert.deepStrictEqual(said('batch_effects_failed'), ['12-1', '13-1']);
    assert.deepStrictEqual(said('batch_recovered'), ['13-1']);
  });
});
