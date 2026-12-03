// A continued order whose only work left is sub-orders without a batch waits for a slot of the
// open-order limit like any other: its ready sub-orders start once it has one (ADR 0464). Recorded
// events and a fake listing, no network (ADR 0021).

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { createIntake, type IntakeNotice, type TargetTracker } from '../../src/engine/intake.ts';
import type { Claimant, TargetIssue } from '../../src/engine/issue-claims.ts';
import { type Limits, openOrders, waitingOrders } from '../../src/engine/limits.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { blockersNotRead } from '../helpers/blockers.ts';
import { decomposedCommand } from '../helpers/decomposed.ts';
import { fakeGitHub } from '../helpers/fake-github.ts';
import { createdOf } from '../helpers/fake-github-api.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { addedByAuthor } from '../helpers/labels-added.ts';
import { continueCommand, pauseCommand } from '../helpers/pause-commands.ts';

const brewery = 'alice/brewery';
const web = 'acme/web';
const now = new Date('2026-10-26T09:00:00.000Z');
const alice: Claimant = { brewery, login: 'alice' };
const recipes = fakeRecipes({ half: fakeRecipe({ steps: ['plan'] }) });
const limits: Limits = { openOrders: 3, recipe: () => undefined };

const issue = (number: number, labels: readonly string[]): TargetIssue => ({
  number,
  state: 'open',
  pullRequest: false,
  labels,
  milestone: undefined,
  assignees: [],
  author: 'alice',
  created: createdOf(number),
  blockedBy: 0,
});

describe('a continued order with only sub-orders left, at the open-order limit (ADR 0464)', () => {
  let store: EventStore;
  let log: CommandLog;
  let notices: IntakeNotice[];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
    notices = [];
  });
  afterEach(() => store.close());

  const accept = (command: Parameters<CommandLog['issue']>[0]): void => {
    const decision = log.issue(command, now);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  const brewing = (number: number): void => {
    const batchId = `${number}-1`;
    accept({ kind: 'order', batchId, order: { issue: number } });
    accept({
      kind: 'route',
      batchId,
      recipe: 'half',
      reason: 'the label recipe:half',
      source: 'label',
    });
  };
  /** Puts the batch `batchId` to wait on a sibling that was cancelled: it is Conditioning. */
  const conditioning = (batchId: string): void => {
    accept({ kind: 'order', batchId: '9-1', order: { issue: 9 } });
    accept({ kind: 'wait', batchId, on: { kind: 'sibling', batchId: '9-1' } });
    accept({ kind: 'cancel', batchId: '9-1', by: 'alice', via: 'terminal' });
  };
  const poll = async (): Promise<void> => {
    const issues = [1, 10, 11].map((number) => issue(number, ['recipe:half']));
    const tracker: TargetTracker = {
      issues: async (repo) => (repo === brewery ? issues : []),
      pullRequest: async () => 'open',
      labelsAdded: addedByAuthor(() => issues),
      blockers: blockersNotRead,
    };
    await createIntake({
      log,
      brewery,
      tracker,
      claims: fakeGitHub().host,
      claimant: alice,
      authors: ['alice'],
      repositories: [],
      capacity: 10,
      limits,
      clock: () => now,
      report: (notice) => notices.push(notice),
    }).poll();
  };
  const lanes = () => [...log.state().batches.keys()];

  /** Order #1 is Conditioning with sub-orders #10 and #11 left, and paused; #2, #3 and #4 are open. */
  const atTheLimit = (): void => {
    accept({ kind: 'order', batchId: '1-1', order: { issue: 1 } });
    conditioning('1-1');
    accept(decomposedCommand('1-1', [10, 11], web));
    accept(pauseCommand(1));
    for (const number of [2, 3, 4]) brewing(number);
  };

  it('waits for a slot, and starts none of its sub-orders until one frees', async () => {
    atTheLimit();
    accept(continueCommand(1));
    assert.deepStrictEqual([...waitingOrders(log.state(), limits.openOrders).keys()], ['#1']);
    assert.equal(openOrders(log.state(), limits.openOrders).size, 3);

    await poll();
    assert.deepStrictEqual(lanes(), ['1-1', '9-1', '2-1', '3-1', '4-1']);
    assert.deepStrictEqual(
      notices.filter((notice) => notice.kind === 'held').map((notice) => notice.issue),
      [10, 11],
    );

    accept(pauseCommand(4));
    await poll();
    assert.deepStrictEqual(lanes(), ['1-1', '9-1', '2-1', '3-1', '4-1', '10-1', '11-1']);
    assert.deepStrictEqual([...waitingOrders(log.state(), limits.openOrders).keys()], []);
  });

  it('starts its sub-orders at once when a continue finds the open orders below the limit', async () => {
    accept({ kind: 'order', batchId: '1-1', order: { issue: 1 } });
    conditioning('1-1');
    accept(decomposedCommand('1-1', [10, 11], web));
    accept(pauseCommand(1));
    accept(continueCommand(1));
    assert.deepStrictEqual([...waitingOrders(log.state(), limits.openOrders).keys()], []);
    await poll();
    assert.deepStrictEqual(lanes(), ['1-1', '9-1', '10-1', '11-1']);
  });
});
