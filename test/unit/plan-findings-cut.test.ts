// What a planner is sent back with when a review recorded no major finding, and that a review with more
// findings than an event keeps drops its notes before its major ones.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { planRouteOf } from '../../src/brewers/attempt-routes.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { runningAttempt } from '../../src/engine/fold.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { eventBuilders } from '../helpers/events.ts';
import { alternatives, subOrder } from '../helpers/mash-plan.ts';
import { defaultInputs, readySetup } from '../helpers/turned-off.ts';

const now = new Date('2026-11-10T09:00:00.000Z');
const batchId = 'web-7';
const { recipes } = readySetup(defaultInputs());

const planned: Ending = {
  kind: 'succeeded',
  output: {
    status: 'done',
    summary: 'Planned',
    assumptions: [],
    subOrders: [subOrder('schema')],
    alternatives,
  },
};
const approves: Ending = {
  kind: 'succeeded',
  output: { status: 'done', summary: 'Fine', assumptions: [], verdict: 'approve', findings: [] },
};
const finding = (severity: 'major' | 'minor', why: string, introduced = true) => ({
  severity,
  why,
  introduced,
  confidence: 0.9,
});
const sendsBack = (...findings: ReturnType<typeof finding>[]): Ending => ({
  kind: 'blocked',
  blockerKind: 'findings',
  summary: 'the Taster sends it back',
  findings,
});

describe('the findings of a plan review that go back to the planner', () => {
  let store: EventStore;
  let log: CommandLog;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
    accept({ kind: 'order', batchId, order: { issue: 7 } });
    accept({ kind: 'route', batchId, recipe: 'mash', reason: 'label', source: 'label' });
    run('plan', planned);
  });
  afterEach(() => store.close());

  const accept = (command: Parameters<CommandLog['issue']>[0]): void => {
    const decision = log.issue(command, now);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  const batch = () => log.state().batches.get(batchId) ?? assert.fail('no batch');
  const run = (stepId: string, ending: Ending): void => {
    const step = batch().steps.get(stepId);
    const attempt = step && runningAttempt(step);
    assert.equal(attempt?.phase, 'scheduled', `${stepId} is scheduled`);
    const ref = { batchId, stepId, attempt: attempt.attempt };
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref }),
    });
    accept({ kind: 'finish', ...ref, ending });
  };
  /** The text the planner's second attempt is sent back with. */
  const sentBack = (): string =>
    planRouteOf(batch(), { batchId, stepId: 'plan', attempt: 2 })?.text ?? 'no route of its own';

  it('hold a major finding raised after more notes than the event keeps', () => {
    const notes = Array.from({ length: 120 }, (_, n) => finding('minor', `schema: note ${n}`));
    run('coverage', sendsBack(...notes, finding('major', 'nothing changes the checkout')));
    run('sizing', approves);
    assert.match(sentBack(), /nothing changes the checkout/);
    assert.doesNotMatch(sentBack(), /note \d/);
  });

  it('hold no note when the review recorded no major one', () => {
    run('coverage', sendsBack(finding('minor', 'schema: it was there before', false)));
    run('sizing', approves);
    assert.match(sentBack(), /coverage/);
    assert.match(sentBack(), /no major finding/);
    assert.doesNotMatch(sentBack(), /it was there before/);
  });
});
