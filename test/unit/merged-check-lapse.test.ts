// What the check of a merged tree's slot record leaves out of the queue once nothing will act on it
// (ADR 0539): a record past its deadline, and the scheduled checks no driver starts. The state is
// folded from events, and the command log is the real one on a store in memory (ADR 0021).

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
import { createMergedChecks, type MergedCheckEnd } from '../../src/engine/merged-checks.ts';
import { checkRecipes, stepBatch } from '../helpers/check-batches.ts';
import { judgedLog, judgedNow } from '../helpers/judged-checks-log.ts';
import { firstHead, openedOnTap, slotRecord } from '../helpers/open-pull-request.ts';

const at = (minute: number): string => new Date(Date.UTC(2026, 11, 3, 12, minute)).toISOString();
const clockAt = (minute: number) => () => new Date(at(minute));
const second = 'https://github.com/acme/api/pull/13';
const green = { batchId: 'c2', stepId: 'green', attempt: 1 };

describe('a record of the check of a merged tree lapses at its deadline (ADR 0539)', () => {
  const slots = (minute: number) =>
    checkSlots(checkRecipes, 1, undefined, undefined, clockAt(minute)) ?? assert.fail('a cap');

  it('counts a slot it holds until its deadline, and not from then on', () => {
    const state = fold([...openedOnTap('m1'), slotRecord('m1', 'taken', at(50))]);
    assert.equal(runningChecks(state, slots(49)), 1);
    assert.equal(runningChecks(state, slots(50)), 0);
    assert.equal(runningChecks(state, slots(51)), 0);
  });

  it('holds a check behind a merged tree that waits until its deadline, and not from then on', () => {
    // Out of order: the merged tree of m2 lapses at 40, the one of m1 at 50, the green is due at 45.
    const state = fold([
      ...stepBatch('c2', { deadlineAt: at(45) }),
      ...openedOnTap('m1'),
      slotRecord('m1', 'waits', at(50)),
      ...openedOnTap('m2', 'ale', firstHead, second),
      slotRecord('m2', 'waits', at(40), second),
    ]);
    assert.equal(waitsForSlot(state, slots(39), green), true);
    // m2 lapsed: nothing before the green takes the slot but m1 which is due after it.
    assert.equal(waitsForSlot(state, slots(41), green), false);
    assert.equal(waitsForSlot(state, slots(41), mergedTreeRef('m1')), true);
  });

  it('asks what else takes a slot of the running attempt, and of no step that has none', () => {
    const asked: unknown[] = [];
    const capped =
      checkSlots(checkRecipes, 1, undefined, (ref) => asked.push(ref) > 0) ?? assert.fail('a cap');
    const state = fold(
      stepBatch('b2', { recipe: 'planned', deadlineAt: at(30), startedAt: at(0) }),
    );
    const batch = state.batches.get('b2') ?? assert.fail('b2');
    assert.equal(capped.isCheck(batch, 'plan'), true);
    assert.deepStrictEqual(asked, [{ batchId: 'b2', stepId: 'plan', attempt: 1 }]);
    assert.equal(capped.isCheck(batch, 'no such step'), false);
    assert.equal(asked.length, 1);
  });

  it('keeps every record when it reads no time', () => {
    const state = fold([...openedOnTap('m1'), slotRecord('m1', 'taken', at(50))]);
    assert.equal(runningChecks(state, checkSlots(checkRecipes, 1) ?? assert.fail('a cap')), 1);
  });
});

describe('createMergedChecks and the checks no driver starts (ADR 0539)', () => {
  const stores: EventStore[] = [];
  afterEach(() => {
    for (const store of stores.splice(0)) store.close();
  });

  /** The runs that start for m1, whose slot a green due before its deadline may hold. */
  const startedWhen = (starts: (batchId: string) => boolean): string[] => {
    const opened = judgedLog([
      ...stepBatch('c2', { deadlineAt: new Date(judgedNow.getTime() + 60_000).toISOString() }),
      ...openedOnTap('m1'),
    ]);
    stores.push(opened.store);
    const started: string[] = [];
    const merged = createMergedChecks({
      log: opened.log,
      clock: () => judgedNow,
      run: (due) => {
        started.push(due.batchId);
        return new Promise<MergedCheckEnd>(() => {});
      },
      failed: (what, error) => assert.fail(`${what}: ${String(error)}`),
      slots: checkSlots(checkRecipes, 1) ?? assert.fail('a cap'),
      starts: (ref) => starts(ref.batchId),
    });
    merged.due({
      batchId: 'm1',
      pullRequest: 'https://github.com/acme/api/pull/12',
      branch: 'main',
      tip: 'e'.repeat(40),
      head: firstHead,
      checked: 0,
    });
    merged.poll(new AbortController().signal);
    return started;
  };

  /** A merged check over a log that refuses every record, whose due run passes at once. */
  const refusing = (slots?: ReturnType<typeof checkSlots>) => {
    const opened = judgedLog(openedOnTap('m1'));
    stores.push(opened.store);
    const said: string[] = [];
    const started: string[] = [];
    const merged = createMergedChecks({
      log: {
        ...opened.log,
        issue: () => ({ kind: 'refused' as const, reason: 'the log is not ours' }),
      },
      clock: () => judgedNow,
      run: async (due) => {
        started.push(due.batchId);
        return { kind: 'passed' };
      },
      failed: (what, error) => said.push(`${what}: ${String(error)}`),
      ...(slots === undefined ? {} : { slots }),
    });
    merged.due({
      batchId: 'm1',
      pullRequest: 'https://github.com/acme/api/pull/12',
      branch: 'main',
      tip: 'e'.repeat(40),
      head: firstHead,
      checked: 0,
    });
    merged.poll(new AbortController().signal);
    return { merged, said, started };
  };

  it('says what it could not record of its slot, and starts its run', () => {
    const { said, started } = refusing(checkSlots(checkRecipes, 1));
    assert.deepStrictEqual(started, ['m1']);
    // The wait and the slot are each refused, and each is said.
    assert.deepStrictEqual(said, [
      'recording the check slot of https://github.com/acme/api/pull/12: Error: the log is not ours',
      'recording the check slot of https://github.com/acme/api/pull/12: Error: the log is not ours',
    ]);
  });

  it('says what it could not record of its checks', async () => {
    const { merged, said, started } = refusing();
    await merged.settled();
    assert.deepStrictEqual(started, ['m1']);
    assert.deepStrictEqual(said, [
      'recording the checks of https://github.com/acme/api/pull/12: Error: the log is not ours',
    ]);
  });

  it('waits behind a scheduled check a driver would start', () => {
    assert.deepStrictEqual(
      startedWhen((batchId) => batchId === 'c2'),
      [],
    );
  });

  it('is not held back by a scheduled check no driver would start', () => {
    assert.deepStrictEqual(
      startedWhen(() => false),
      ['m1'],
    );
  });
});
