// The merged-tree slot of a batch that left tap (ADR 1468): a `waits` record counts for nothing,
// since no run takes its place, and a restarted serve frees the slot a killed serve left even when
// a run of its own started first. The command log is the real one on a store in memory.

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  checkSlots,
  mergedTreeRef,
  runningChecks,
  waitsForSlot,
} from '../../src/engine/check-slots.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { createMergedChecks, type MergedCheckEnd } from '../../src/engine/merged-checks.ts';
import { checkRecipes, stepBatch } from '../helpers/check-batches.ts';
import { judgedLog, judgedNow, tickOf } from '../helpers/judged-checks-log.ts';
import {
  baseChecked,
  checksFinished,
  firstHead,
  openedOnTap,
  secondHead,
  slotRecord,
} from '../helpers/open-pull-request.ts';

const second = 'https://github.com/acme/api/pull/13';

describe('the slot of a merged tree check whose batch left tap (ADR 1468)', () => {
  const stores: EventStore[] = [];
  afterEach(() => {
    for (const store of stores.splice(0)) store.close();
  });

  const slots = checkSlots(checkRecipes, 2) ?? assert.fail('a cap of 2');
  const green = { batchId: 'c2', stepId: 'green', attempt: 1 };

  it('holds a scheduled green behind a wait while its batch is on tap, and no more once the failing checks sent it to the fix step', () => {
    const opened = judgedLog([
      ...stepBatch('c1', {
        deadlineAt: '2026-10-15T14:00:00.000Z',
        startedAt: '2026-10-15T12:00:00.000Z',
      }),
      ...stepBatch('c2', { deadlineAt: '2026-10-15T12:45:00.000Z' }),
      ...openedOnTap('m1'),
      slotRecord('m1', 'waits', '2026-10-15T12:40:00.000Z'),
      checksFinished('m1', firstHead),
    ]);
    stores.push(opened.store);
    // One free slot of two: the wait due at 12:40 takes it before the green due at 12:45.
    assert.equal(waitsForSlot(opened.log.state(), slots, green), true);
    assert.equal(waitsForSlot(opened.log.state(), slots, mergedTreeRef('m1')), false);

    const fixes = tickOf(opened.log).filter(({ kind }) => kind === 'fix_pull_request');
    assert.equal(fixes.length, 1);
    assert.equal(opened.log.issue(fixes[0] as never, judgedNow).kind, 'accepted');
    assert.notEqual(opened.log.state().batches.get('m1')?.lane.kind, 'on_tap');
    assert.equal(opened.log.state().batches.get('m1')?.baseCheckSlot?.phase, 'waits');

    assert.equal(waitsForSlot(opened.log.state(), slots, green), false);
  });
});

describe('the slot a killed serve left on a batch that left tap meanwhile (ADR 1468)', () => {
  const stores: EventStore[] = [];
  afterEach(() => {
    for (const store of stores.splice(0)) store.close();
  });

  const slots = checkSlots(checkRecipes, 1) ?? assert.fail('a cap of 1');
  const green = { batchId: 'c2', stepId: 'green', attempt: 1 };

  /** A serve that just started over a log whose batch `m1` holds a `taken` slot and is on tap. */
  const restarted = () => {
    const opened = judgedLog([
      ...stepBatch('c2', { deadlineAt: '2026-10-15T13:00:00.000Z' }),
      ...openedOnTap('m1'),
      slotRecord('m1', 'taken', '2026-10-15T12:55:00.000Z'),
      checksFinished('m1', firstHead),
    ]);
    stores.push(opened.store);
    const merged = createMergedChecks({
      log: opened.log,
      clock: () => judgedNow,
      run: () => assert.fail('a run started'),
      failed: (what, error) => assert.fail(`${what}: ${String(error)}`),
      slots,
    });
    return { merged, log: opened.log };
  };

  it('frees the slot when the failing checks sent its batch to the fix step before the restart', async () => {
    const { merged, log } = restarted();
    const fixes = tickOf(log).filter(({ kind }) => kind === 'fix_pull_request');
    assert.equal(fixes.length, 1);
    assert.equal(log.issue(fixes[0] as never, judgedNow).kind, 'accepted');
    assert.notEqual(log.state().batches.get('m1')?.lane.kind, 'on_tap');
    assert.equal(runningChecks(log.state(), slots), 1);

    merged.poll(new AbortController().signal);
    await merged.settled();

    assert.equal(runningChecks(log.state(), slots), 0);
    assert.equal(waitsForSlot(log.state(), slots, green), false);
  });

  it('keeps the slot of a batch still on tap whose latest check is a failure, until it lapses', async () => {
    const { merged, log } = restarted();

    merged.poll(new AbortController().signal);
    await merged.settled();

    assert.equal(runningChecks(log.state(), slots), 1);
  });
});

describe('a restarted serve with a run of its own (ADR 1468)', () => {
  const stores: EventStore[] = [];
  afterEach(() => {
    for (const store of stores.splice(0)) store.close();
  });

  const slots = checkSlots(checkRecipes, 2) ?? assert.fail('a cap of 2');

  it('frees the slot a killed serve left once the intake finds its branch moved, while its own run still runs', async () => {
    const opened = judgedLog([
      ...openedOnTap('m1'),
      slotRecord('m1', 'taken', '2026-10-15T12:55:00.000Z'),
      ...openedOnTap('m2', 'ale', firstHead, second),
    ]);
    stores.push(opened.store);
    const calls: ((end: MergedCheckEnd) => void)[] = [];
    const merged = createMergedChecks({
      log: opened.log,
      clock: () => judgedNow,
      run: () =>
        new Promise<MergedCheckEnd>((resolve) => {
          calls.push(resolve);
        }),
      failed: (what, error) => assert.fail(`${what}: ${String(error)}`),
      slots,
    });
    const live = new AbortController().signal;
    // The first poll runs before the intake pass found the branch moved: the pull request of m2
    // takes the second slot.
    merged.due({
      batchId: 'm2',
      pullRequest: second,
      branch: 'main',
      tip: 'e'.repeat(40),
      head: firstHead,
      checked: 0,
    });
    merged.poll(live);
    assert.equal(calls.length, 1);
    assert.equal(runningChecks(opened.log.state(), slots), 2);

    const moved = baseChecked('m1', firstHead, undefined, { branchMoved: secondHead });
    assert.equal(
      opened.log.issue({ kind: 'record', event: moved as never }, judgedNow).kind,
      'accepted',
    );
    merged.poll(live);
    assert.equal(runningChecks(opened.log.state(), slots), 1);
    assert.equal(opened.log.state().batches.get('m2')?.baseCheckSlot?.phase, 'taken');

    calls[0]?.({ kind: 'stopped' });
    await merged.settled();
  });
});
