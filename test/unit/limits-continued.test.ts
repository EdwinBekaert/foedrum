// The parts of a continued order against the open-order limit (docs/design/intake/limits.md).
// Recorded events only, no network.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Command } from '../../src/engine/decide.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import {
  type Limits,
  limitLines,
  mayHold,
  openOrders,
  startTally,
} from '../../src/engine/limits.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { continueCommand, pauseCommand } from '../helpers/pause-commands.ts';

const web = 'acme/web';
const now = new Date('2026-10-26T09:00:00.000Z');
const recipes = fakeRecipes({ half: fakeRecipe({ steps: ['plan'] }) });
const limitsAt = (openLimit: number): Limits => ({
  openOrders: openLimit,
  recipe: () => undefined,
});

describe('the parts of a continued order and the open-order limit', () => {
  let store: EventStore;
  let log: CommandLog;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
  });
  afterEach(() => store.close());

  const accept = (command: Command): void => {
    const decision = log.issue(command, now);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  const brewing = (number: number): void => {
    const batchId = `${number}-1`;
    accept({ kind: 'order', batchId, order: { issue: number } });
    accept({ kind: 'route', batchId, recipe: 'half', reason: 'label', source: 'label' });
  };
  const onTap = (batchId: string): void => {
    const ref = { batchId, stepId: 'plan', attempt: 1 };
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({ at: now.toISOString(), ...ref }),
    });
    const output = { status: 'done' as const, summary: 'Done', assumptions: [] };
    accept({ kind: 'finish', ...ref, ending: { kind: 'succeeded', output } });
  };
  /** Order #1 split into `parts`, its own batch on tap; #11 waits for the code of #10. */
  const split = (parts: readonly number[]): void => {
    brewing(1);
    accept({
      kind: 'record',
      event: eventBuilders['order.decomposed']({
        batchId: '1-1',
        subOrders: parts.map((issue) => ({ issue, repo: web })),
        dependencies: parts.includes(11) ? [{ subOrder: 11, blockedBy: 10, kind: 'code' }] : [],
      }),
    });
    onTap('1-1');
  };
  const pauseAndContinue = (): void => {
    accept(pauseCommand());
    accept(continueCommand());
  };

  it('holds a part at the limit that the store does not yet see as able to start, and lets it start below the limit', () => {
    split([10, 11]);
    accept({ kind: 'order', batchId: '10-1', order: { issue: 10 }, parentBatchId: '1-1' });
    accept({ kind: 'route', batchId: '10-1', recipe: 'half', reason: 'plan', source: 'label' });
    onTap('10-1');
    pauseAndContinue();
    brewing(2);
    // GitHub's links, which the walk reads, may free #11 before the store records a merge.
    const entry = {
      order: { issue: 1 },
      created: now.toISOString(),
      source: 0,
      subOrder: { issue: 11, parentBatchId: '1-1' },
    };
    assert.deepStrictEqual(startTally(log.state(), [], limitsAt(1)).hold(entry), {
      kind: 'open_orders',
      limit: 1,
    });
    assert.equal(startTally(log.state(), [], limitsAt(2)).hold(entry), undefined);
  });

  it('takes a slot while one of its parts can start, though another waits for a code blocker', () => {
    split([10, 11]);
    pauseAndContinue();
    assert.deepStrictEqual([...openOrders(log.state(), 1).keys()], ['#1']);
  });

  it('names a claimed order by its target issue while only a part of it is under way', () => {
    accept({ kind: 'order', batchId: 'web-7', order: { issue: 7, repo: web } });
    accept({
      kind: 'record',
      event: eventBuilders['effect.applied']({ key: '["web-7","order.issue"]', result: 20 }),
    });
    accept({
      kind: 'record',
      event: eventBuilders['order.decomposed']({
        batchId: 'web-7',
        subOrders: [{ issue: 21, repo: web }],
        dependencies: [],
      }),
    });
    accept({ kind: 'order', batchId: '1-1', order: { issue: 1 } });
    accept({ kind: 'wait', batchId: 'web-7', on: { kind: 'sibling', batchId: '1-1' } });
    accept({ kind: 'cancel', batchId: '1-1', by: 'alice', via: 'terminal' });
    accept({ kind: 'order', batchId: '21-1', order: { issue: 21 }, parentBatchId: 'web-7' });
    assert.deepStrictEqual([...openOrders(log.state()).values()], ['#20 (web#7)']);
  });

  it('lets status read the limits while a part that can start is all that counts', () => {
    split([10]);
    pauseAndContinue();
    assert.equal(mayHold(log.state()), true);
    assert.deepStrictEqual(limitLines(log.state(), limitsAt(1)), [
      'open orders: 1 of 1 (#1); new orders wait',
    ]);
  });
});
