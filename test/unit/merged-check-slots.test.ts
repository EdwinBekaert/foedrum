// The check of an open pull request's merged tree under the Brewery's cap on check steps
// (ADR 0539): how the folded state counts it and queues it, and how the run takes its slot. The
// state is folded from events, and the command log is the real one on a store in memory.

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  checkSlots,
  mergedTreeRef,
  runningChecks,
  waitsForSlot,
} from '../../src/engine/check-slots.ts';
import type { CommandLog } from '../../src/engine/command-log.ts';
import type { RecordedEvent } from '../../src/engine/decide.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold, type State } from '../../src/engine/fold.ts';
import {
  createMergedChecks,
  type MergedCheckDue,
  type MergedCheckEnd,
  MOST_RUN_MS,
} from '../../src/engine/merged-checks.ts';
import type { Event } from '../../src/schemas/events.ts';
import { checkRecipes, stepBatch } from '../helpers/check-batches.ts';
import { eventBuilders } from '../helpers/events.ts';
import { judgedLog, judgedNow, tickOf } from '../helpers/judged-checks-log.ts';
import {
  baseChecked,
  firstHead,
  openedOnTap,
  secondHead,
  slotRecord,
} from '../helpers/open-pull-request.ts';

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
      eventBuilders['pull_request.ended']({ batchId: 'm1', pullRequest: first, state: 'merged' }),
    ]);
    assert.equal(runningChecks(state, slots(1)), 0);
  });

  it('counts no check of a merged tree of a batch that left tap', () => {
    const state = fold([
      ...openedOnTap('m1'),
      slotRecord('m1', 'taken', at(50)),
      eventBuilders['batch.cancelled']({ batchId: 'm1', by: 'ann', via: 'terminal', at: at(1) }),
    ]);
    assert.equal(runningChecks(state, slots(1)), 0);
  });

  it('frees the slot when its pull request is checked, and keeps the slot of another pull request', () => {
    const held: Event[] = [
      ...openedOnTap('m1'),
      eventBuilders['batch.on_tap']({ batchId: 'm1', pullRequests: [first, second] }),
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

  // The intake pass records these while the merged-tree run still reads the base it began with;
  // only the run's own record ends its check.
  it("keeps the slot of its pull request when the intake pass records the pull request's conflict", () => {
    const state = fold([
      ...openedOnTap('m1'),
      slotRecord('m1', 'taken', at(50)),
      baseChecked('m1', firstHead, undefined, { conflicts: ['src/a.ts'] }),
    ]);
    assert.deepStrictEqual(state.batches.get('m1')?.baseCheckSlot, {
      pullRequest: first,
      phase: 'taken',
      deadlineAt: at(50),
    });
    assert.equal(runningChecks(state, slots(1)), 1);
  });

  it("keeps the slot of its pull request when the intake pass records the pull request's moved branch", () => {
    const state = fold([
      ...openedOnTap('m1'),
      slotRecord('m1', 'taken', at(50)),
      baseChecked('m1', firstHead, undefined, { branchMoved: secondHead }),
    ]);
    assert.deepStrictEqual(state.batches.get('m1')?.baseCheckSlot, {
      pullRequest: first,
      phase: 'taken',
      deadlineAt: at(50),
    });
    assert.equal(runningChecks(state, slots(1)), 1);
  });

  it('holds no scheduled check behind the wait of a pull request the intake pass recorded a conflict of', () => {
    const events = [
      ...stepBatch('c1', { deadlineAt: at(120), startedAt: at(0) }),
      ...stepBatch('c2', { deadlineAt: at(45) }),
      ...openedOnTap('m1'),
      slotRecord('m1', 'waits', at(40)),
    ];
    const green = { batchId: 'c2', stepId: 'green', attempt: 1 };
    // One free slot of two: the merged tree due at 40 takes it before the green due at 45.
    assert.equal(waitsForSlot(fold(events), slots(2), green), true);
    const checked = fold([
      ...events,
      baseChecked('m1', firstHead, undefined, { conflicts: ['src/a.ts'] }),
    ]);
    assert.equal(waitsForSlot(checked, slots(2), green), false);
  });

  // A run that stopped writes no check, so the slot it held is freed by a record of its own.
  it('frees the slot of its pull request when its run released it, and keeps the slot of another pull request', () => {
    const held: Event[] = [
      ...openedOnTap('m1'),
      eventBuilders['batch.on_tap']({ batchId: 'm1', pullRequests: [first, second] }),
      slotRecord('m1', 'taken', at(50)),
    ];
    const other = fold([...held, slotRecord('m1', 'released', at(10), second)]);
    assert.deepStrictEqual(other.batches.get('m1')?.baseCheckSlot, {
      pullRequest: first,
      phase: 'taken',
      deadlineAt: at(50),
    });
    const same = fold([...held, slotRecord('m1', 'released', at(10), first)]);
    assert.equal(same.batches.get('m1')?.baseCheckSlot, undefined);
    assert.equal(runningChecks(same, slots(1)), 0);
  });

  it('keeps no trace of a record written again once its run released the slot, and records no check', () => {
    const state = fold([
      ...openedOnTap('m1'),
      eventBuilders['pull_request.base_check_slot']({
        batchId: 'm1',
        pullRequest: first,
        phase: 'waits',
        deadlineAt: at(20),
        lapsesAt: at(50),
      }),
      slotRecord('m1', 'released', at(10)),
    ]);
    assert.equal(state.batches.get('m1')?.baseCheckSlot, undefined);
    assert.equal(state.batches.get('m1')?.baseChecks, undefined);
  });

  it('lapses a record at its deadline, or at its later lapse when it was written again', () => {
    const readAt = (minute: number) =>
      checkSlots(checkRecipes, 1, undefined, undefined, () => new Date(at(minute))) ??
      assert.fail('a cap of 1');
    const at30 = readAt(30);
    const at50 = readAt(50);
    const running = stepBatch('c1', { deadlineAt: at(120), startedAt: at(0) });
    const writtenAgain = eventBuilders['pull_request.base_check_slot']({
      batchId: 'm1',
      pullRequest: first,
      phase: 'waits',
      deadlineAt: at(20),
      lapsesAt: at(50),
    });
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
      eventBuilders['batch.on_tap']({ batchId: 'm1', pullRequests: [first] }),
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

describe('the slot of a merged tree check whose pull request is no longer due (ADR 0539)', () => {
  const stores: EventStore[] = [];
  afterEach(() => {
    for (const store of stores.splice(0)) store.close();
  });

  const live = new AbortController().signal;
  const runTip = 'e'.repeat(40);
  const newTip = 'a'.repeat(40);
  const green = { batchId: 'c2', stepId: 'green', attempt: 1 };
  /** Lets the run's settled promises and the records after them go first. */
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

  /**
   * The run of batch `m1` at `runTip` under a cap of one, underway and holding the slot; a run that
   * ends `stopped` once its signal aborts, and otherwise when the test says so.
   */
  const underway = (more: readonly Event[] = [], endsAtOnce = true) => {
    const opened = judgedLog([...more, ...openedOnTap('m1')]);
    stores.push(opened.store);
    const slots = checkSlots(checkRecipes, 1) ?? assert.fail('a cap');
    const calls: { signal: AbortSignal; end: (end: MergedCheckEnd) => void }[] = [];
    const merged = createMergedChecks({
      log: opened.log,
      clock: () => judgedNow,
      run: (_due, signal) =>
        new Promise<MergedCheckEnd>((resolve) => {
          calls.push({ signal, end: resolve });
          if (endsAtOnce) {
            signal.addEventListener('abort', () => resolve({ kind: 'stopped' }), { once: true });
          }
        }),
      failed: (what, error) => assert.fail(`${what}: ${String(error)}`),
      slots,
    });
    merged.due({
      batchId: 'm1',
      pullRequest: first,
      branch: 'main',
      tip: runTip,
      head: firstHead,
      checked: 0,
    });
    merged.poll(live);
    assert.equal(calls.length, 1);
    return {
      merged,
      calls,
      slots,
      log: opened.log,
      state: () => opened.log.state(),
      held: () => runningChecks(opened.log.state(), slots),
      record: (event: RecordedEvent) =>
        assert.equal(opened.log.issue({ kind: 'record', event }, judgedNow).kind, 'accepted'),
      recordedTips: () =>
        opened.log
          .state()
          .batches.get('m1')
          ?.baseChecks?.map(({ tip }) => tip) ?? [],
    };
  };

  const conflict = baseChecked('m1', firstHead, newTip, {
    conflicts: ['src/a.ts'],
  }) as RecordedEvent;

  it('keeps the slot of a run underway when the intake pass records a conflict of its pull request', () => {
    const { held, record } = underway();
    assert.equal(held(), 1);
    record(conflict);
    assert.equal(held(), 1);
  });

  it('holds a scheduled green behind a run until it stopped after a conflict, and no longer', async () => {
    const { merged, calls, slots, state, record } = underway(
      stepBatch('c2', { deadlineAt: at(45) }),
    );
    assert.equal(waitsForSlot(state(), slots, green), true);
    record(conflict);
    assert.equal(waitsForSlot(state(), slots, green), true);
    merged.poll(live);
    await settle();
    assert.equal(calls[0]?.signal.aborted, true);
    await merged.settled();
    assert.equal(waitsForSlot(state(), slots, green), false);
  });

  /** The tick's fix command for the conflict of m1, issued: the batch leaves tap for its fix step. */
  const sentToFix = (log: CommandLog, state: () => State) => {
    const fixes = tickOf(log).filter(({ kind }) => kind === 'fix_pull_request');
    assert.equal(fixes.length, 1);
    assert.equal(log.issue(fixes[0] as never, judgedNow).kind, 'accepted');
    assert.notEqual(state().batches.get('m1')?.lane.kind, 'on_tap');
  };

  it('keeps the slot of a run counted when a conflict sends its batch to the fix step while the run still runs', () => {
    const { held, record, log, state } = underway();
    record(conflict);
    sentToFix(log, state);
    assert.equal(held(), 1);
  });

  it('holds a scheduled green behind a run until it stopped after a conflict sent its batch to the fix step, and no longer', async () => {
    const { merged, calls, slots, state, record, log } = underway(
      stepBatch('c2', { deadlineAt: at(45) }),
      false,
    );
    record(conflict);
    sentToFix(log, state);
    assert.equal(waitsForSlot(state(), slots, green), true);
    merged.poll(live);
    await settle();
    // The run was told to stop and has not ended: its processes are still being killed.
    assert.equal(calls[0]?.signal.aborted, true);
    assert.equal(waitsForSlot(state(), slots, green), true);
    calls[0]?.end({ kind: 'stopped' });
    await merged.settled();
    assert.equal(waitsForSlot(state(), slots, green), false);
  });

  it('holds a scheduled green behind a run until it stopped after a conflict, and no longer, while its batch stays on tap', async () => {
    const { merged, calls, slots, state, record } = underway(
      stepBatch('c2', { deadlineAt: at(45) }),
      false,
    );
    record(conflict);
    merged.poll(live);
    await settle();
    assert.equal(calls[0]?.signal.aborted, true);
    assert.equal(waitsForSlot(state(), slots, green), true);
    calls[0]?.end({ kind: 'stopped' });
    await merged.settled();
    assert.equal(waitsForSlot(state(), slots, green), false);
  });

  // The record of a conflict or a moved branch leaves the slot counted until the run stopped.
  const stopsHoldingTheSlot: [string, RecordedEvent][] = [
    ['a conflict of its pull request', conflict],
    [
      'a moved branch of its pull request',
      baseChecked('m1', firstHead, newTip, { branchMoved: secondHead }) as RecordedEvent,
    ],
  ];
  for (const [name, event] of stopsHoldingTheSlot) {
    it(`stops the run and frees its slot once it stopped, on ${name}`, async () => {
      const { merged, calls, held, record, recordedTips } = underway();
      record(event);
      assert.equal(held(), 1);
      merged.poll(live);
      await settle();
      assert.equal(calls[0]?.signal.aborted, true);
      await merged.settled();
      assert.equal(held(), 0);
      // The run recorded nothing of its own.
      assert.deepStrictEqual(recordedTips(), [newTip]);
    });
  }

  // An ended pull request counts for nothing as soon as its end is recorded, so these two
  // check the stop and what the run records, not the order in which the slot frees.
  const stopsOfAnEnd: [string, RecordedEvent][] = [
    [
      'the merge of its pull request',
      eventBuilders['pull_request.ended']({ batchId: 'm1', pullRequest: first, state: 'merged' }),
    ],
    [
      'the close of its pull request',
      eventBuilders['pull_request.ended']({ batchId: 'm1', pullRequest: first, state: 'closed' }),
    ],
  ];
  for (const [name, event] of stopsOfAnEnd) {
    it(`stops the run and records nothing of it, on ${name}`, async () => {
      const { merged, calls, held, record, recordedTips } = underway();
      record(event);
      merged.poll(live);
      await settle();
      assert.equal(calls[0]?.signal.aborted, true);
      await merged.settled();
      assert.equal(held(), 0);
      assert.deepStrictEqual(recordedTips(), []);
    });
  }

  it('frees the slot of a run that ends after its pull request was checked again, and records nothing of it', async () => {
    const { merged, calls, held, record, recordedTips } = underway();
    record(conflict);
    calls[0]?.end({ kind: 'passed' });
    await merged.settled();
    assert.equal(held(), 0);
    assert.deepStrictEqual(recordedTips(), [newTip]);
  });

  it('frees the slot when the run passes, and records it', async () => {
    const { merged, calls, held, recordedTips } = underway();
    assert.equal(held(), 1);
    calls[0]?.end({ kind: 'passed' });
    await merged.settled();
    assert.equal(held(), 0);
    assert.deepStrictEqual(recordedTips(), [runTip]);
  });

  it('frees the slot when the run fails, and records it', async () => {
    const { merged, calls, held, state } = underway();
    calls[0]?.end({
      kind: 'failed',
      reading: {
        result: 'exited',
        durationMs: 0,
        check: 'test',
        command: 'npm test',
        exitCode: 1,
        tail: 'not ok 1 - adds',
      },
    });
    await merged.settled();
    assert.equal(held(), 0);
    assert.equal(state().batches.get('m1')?.baseChecks?.[0]?.failed?.check, 'test');
  });
});
