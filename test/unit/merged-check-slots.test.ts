// The check of an open pull request's merged tree under the Brewery's cap on check steps (ADR 0526,
// ADR 0539): how the folded state counts it and queues it, and how the run takes its slot. The
// state is folded from events, and the command log is the real one on a store in memory (ADR 0021).

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  checkSlots,
  mergedTreeRef,
  runningChecks,
  waitsForSlot,
} from '../../src/engine/check-slots.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold } from '../../src/engine/fold.ts';
import {
  createMergedChecks,
  type MergedCheckDue,
  type MergedCheckEnd,
  MOST_RUN_MS,
} from '../../src/engine/merged-checks.ts';
import type { Event } from '../../src/schemas/events.ts';
import { checkRecipes, stepBatch } from '../helpers/check-batches.ts';
import { judgedLog, judgedNow } from '../helpers/judged-checks-log.ts';
import { baseChecked, firstHead, openedOnTap, slotRecord } from '../helpers/open-pull-request.ts';

const at = (minute: number): string => new Date(Date.UTC(2026, 11, 3, 12, minute)).toISOString();
const first = 'https://github.com/acme/api/pull/12';
const second = 'https://github.com/acme/api/pull/13';

describe('the check of a merged tree among the check slots (ADR 0539)', () => {
  const slots = (cap: number) => checkSlots(checkRecipes, cap) ?? assert.fail(`a cap of ${cap}`);

  it('counts a check of a merged tree that holds a slot beside a started check step, and none that waits', () => {
    const state = fold([
      ...stepBatch('c1', { deadlineAt: at(30), startedAt: at(0) }),
      ...openedOnTap('m1'),
      slotRecord('m1', 'taken', at(50)),
      ...openedOnTap('m2', 'ale', firstHead, second),
      slotRecord('m2', 'waits', at(40), second),
    ]);
    assert.equal(runningChecks(state, slots(3)), 2);
  });

  it('holds a scheduled check behind a check of a merged tree with an earlier deadline, and not one with a later deadline', () => {
    const state = fold([
      ...stepBatch('c1', { deadlineAt: at(30), startedAt: at(0) }),
      ...stepBatch('c2', { deadlineAt: at(45) }),
      ...openedOnTap('m1'),
      slotRecord('m1', 'waits', at(40)),
      ...openedOnTap('m2', 'ale', firstHead, second),
      slotRecord('m2', 'waits', at(50), second),
    ]);
    // One free slot of two: the merged tree due at 40 takes it before the green due at 45 and the
    // merged tree due at 50, whatever the order the batches came in.
    assert.equal(waitsForSlot(state, slots(2), mergedTreeRef('m1')), false);
    assert.equal(
      waitsForSlot(state, slots(2), { batchId: 'c2', stepId: 'green', attempt: 1 }),
      true,
    );
    assert.equal(waitsForSlot(state, slots(2), mergedTreeRef('m2')), true);
  });

  it('holds a check of a merged tree while the cap is full, and not once a slot is free', () => {
    const events = [
      ...stepBatch('c1', { deadlineAt: at(30), startedAt: at(0) }),
      ...openedOnTap('m1'),
      slotRecord('m1', 'waits', at(40)),
    ];
    assert.equal(waitsForSlot(fold(events), slots(1), mergedTreeRef('m1')), true);
    assert.equal(waitsForSlot(fold(events), slots(2), mergedTreeRef('m1')), false);
  });

  it('counts no check of a merged tree of a pull request that ended', () => {
    const state = fold([
      ...openedOnTap('m1'),
      slotRecord('m1', 'taken', at(50)),
      { type: 'pull_request.ended', batchId: 'm1', pullRequest: first, state: 'merged' },
    ]);
    assert.equal(runningChecks(state, slots(1)), 0);
  });

  it('counts no check of a merged tree of a batch that left tap', () => {
    const state = fold([
      ...openedOnTap('m1'),
      slotRecord('m1', 'taken', at(50)),
      { type: 'batch.cancelled', batchId: 'm1', by: 'ann', via: 'terminal', at: at(1) },
    ]);
    assert.equal(runningChecks(state, slots(1)), 0);
  });

  it('frees the slot when its pull request is checked, and keeps the slot of another pull request', () => {
    const held: Event[] = [
      ...openedOnTap('m1'),
      { type: 'batch.on_tap', batchId: 'm1', pullRequests: [first, second] },
      slotRecord('m1', 'taken', at(50)),
    ];
    const other = fold([...held, baseChecked('m1', firstHead, undefined, {}, second)]);
    assert.deepStrictEqual(other.batches.get('m1')?.baseCheckSlot, {
      pullRequest: first,
      phase: 'taken',
      deadlineAt: at(50),
    });
    const same = fold([...held, baseChecked('m1', firstHead, undefined, {}, first)]);
    assert.equal(same.batches.get('m1')?.baseCheckSlot, undefined);
  });

  it('lapses a record at its deadline, or at its later lapse when it was written again', () => {
    const readAt = (minute: number) =>
      checkSlots(checkRecipes, 1, undefined, undefined, () => new Date(at(minute))) ??
      assert.fail('a cap of 1');
    const at30 = readAt(30);
    const at50 = readAt(50);
    const running = stepBatch('c1', { deadlineAt: at(120), startedAt: at(0) });
    const writtenAgain: Event = {
      type: 'pull_request.base_check_slot',
      batchId: 'm1',
      pullRequest: first,
      phase: 'waits',
      deadlineAt: at(20),
      lapsesAt: at(50),
    };
    const plain = fold([...running, ...openedOnTap('m1'), slotRecord('m1', 'waits', at(20))]);
    const again = fold([...running, ...openedOnTap('m1'), writtenAgain]);
    assert.deepStrictEqual(again.batches.get('m1')?.baseCheckSlot, {
      pullRequest: first,
      phase: 'waits',
      deadlineAt: at(20),
      lapsesAt: at(50),
    });
    // At minute 30 only the record that lapses later still waits; at 50 neither does.
    assert.equal(waitsForSlot(plain, at30, mergedTreeRef('m1')), false);
    assert.equal(waitsForSlot(again, at30, mergedTreeRef('m1')), true);
    assert.equal(waitsForSlot(again, at50, mergedTreeRef('m1')), false);
  });

  it('drops a record of an earlier stay on tap when the batch is put on tap again', () => {
    const state = fold([
      ...stepBatch('c1', { deadlineAt: at(120), startedAt: at(0) }),
      ...openedOnTap('m1'),
      slotRecord('m1', 'waits', at(40)),
      { type: 'batch.on_tap', batchId: 'm1', pullRequests: [first] },
    ]);
    assert.equal(state.batches.get('m1')?.baseCheckSlot, undefined);
    assert.equal(waitsForSlot(state, slots(1), mergedTreeRef('m1')), false);
  });
});

describe('createMergedChecks under the cap on check steps (ADR 0539)', () => {
  const stores: EventStore[] = [];
  afterEach(() => {
    for (const store of stores.splice(0)) store.close();
  });

  const due = (batchId: string, pullRequest: string): MergedCheckDue => ({
    batchId,
    pullRequest,
    branch: 'main',
    tip: 'e'.repeat(40),
    head: firstHead,
    checked: 0,
  });

  /** Merged checks of the batches `events` hold On tap, whose runs `started` lists and which never end. */
  const checksOver = (events: readonly Event[], cap: number) => {
    const opened = judgedLog(events);
    stores.push(opened.store);
    const started: string[] = [];
    const merged = createMergedChecks({
      log: opened.log,
      clock: () => judgedNow,
      run: (each) => {
        started.push(each.batchId);
        return new Promise<MergedCheckEnd>(() => {});
      },
      failed: (what, error) => assert.fail(`${what}: ${String(error)}`),
      slots: checkSlots(checkRecipes, cap) ?? assert.fail('a cap'),
    });
    const phases = () =>
      opened.store
        .eventsAfter(0)
        .flatMap(({ event }) =>
          event.type === 'pull_request.base_check_slot' ? [event.phase] : [],
        );
    return { ...opened, merged, started, phases };
  };
  const live = new AbortController().signal;

  it('records that the check waits, then that it holds a slot, and starts its run', () => {
    const { merged, started, phases, log } = checksOver(openedOnTap('m1'), 1);
    merged.due(due('m1', first));
    merged.poll(live);
    assert.deepStrictEqual(started, ['m1']);
    assert.deepStrictEqual(phases(), ['waits', 'taken']);
    assert.deepStrictEqual(log.state().batches.get('m1')?.baseCheckSlot, {
      pullRequest: first,
      phase: 'taken',
      deadlineAt: new Date(judgedNow.getTime() + MOST_RUN_MS).toISOString(),
    });
  });

  it('starts no run while a started check step holds the only slot, and records its wait once', () => {
    const { merged, started, phases, log } = checksOver(
      [...stepBatch('c1', { deadlineAt: at(30), startedAt: at(0) }), ...openedOnTap('m1')],
      1,
    );
    merged.due(due('m1', first));
    merged.poll(live);
    merged.poll(live);
    assert.deepStrictEqual(started, []);
    assert.deepStrictEqual(phases(), ['waits']);
    assert.equal(log.state().batches.get('m1')?.baseCheckSlot?.phase, 'waits');
  });

  it('is not held back by the slot its own earlier run held when serve stopped', () => {
    const { merged, started, phases } = checksOver(
      [...openedOnTap('m1'), slotRecord('m1', 'taken', at(50))],
      1,
    );
    merged.due(due('m1', first));
    merged.poll(live);
    assert.deepStrictEqual(started, ['m1']);
    assert.deepStrictEqual(phases(), ['taken', 'waits', 'taken']);
  });

  it('keeps its place in the queue when its wait outlasts its record', () => {
    const from = (minute: number) => new Date(judgedNow.getTime() + minute * 60_000).toISOString();
    // The record lapsed five minutes ago; a green scheduled since is due before the run's new lapse.
    const opened = judgedLog([
      ...stepBatch('c1', { deadlineAt: from(300), startedAt: from(-100) }),
      ...stepBatch('c2', { deadlineAt: from(30) }),
      ...openedOnTap('m1'),
      slotRecord('m1', 'waits', from(-5)),
    ]);
    stores.push(opened.store);
    const started: string[] = [];
    const merged = createMergedChecks({
      log: opened.log,
      clock: () => judgedNow,
      run: (each) => {
        started.push(each.batchId);
        return new Promise<MergedCheckEnd>(() => {});
      },
      failed: (what, error) => assert.fail(`${what}: ${String(error)}`),
      slots:
        checkSlots(checkRecipes, 2, undefined, undefined, () => judgedNow) ?? assert.fail('a cap'),
    });
    merged.due(due('m1', first));
    merged.poll(live);
    assert.deepStrictEqual(started, ['m1']);
    const written = opened.store
      .eventsAfter(0)
      .flatMap(({ event }) => (event.type === 'pull_request.base_check_slot' ? [event] : []));
    // The record that lapsed, the record written again, and the slot taken.
    assert.deepStrictEqual(
      written.map((event) => [event.phase, event.deadlineAt, event.lapsesAt]),
      [
        ['waits', from(-5), undefined],
        ['waits', from(-5), from(55)],
        ['taken', from(55), undefined],
      ],
    );
  });

  it('starts the run that may take the slot when the one queued before it may not', () => {
    // Batch m1's earlier run held the only slot when serve stopped; m2 comes due first.
    const { merged, started } = checksOver(
      [
        ...openedOnTap('m1'),
        slotRecord('m1', 'taken', at(50)),
        ...openedOnTap('m2', 'ale', firstHead, second),
      ],
      1,
    );
    merged.due(due('m2', second));
    merged.due(due('m1', first));
    merged.poll(live);
    assert.deepStrictEqual(started, ['m1']);
  });
});
