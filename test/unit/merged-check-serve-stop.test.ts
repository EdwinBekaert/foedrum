// A merged-tree run that serve's own stop ended (ADR 1448): it writes no record of its slot, which
// lapses with its deadline. The command log is the real one on a store in memory.

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { checkSlots, runningChecks, waitsForSlot } from '../../src/engine/check-slots.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { createMergedChecks, type MergedCheckEnd } from '../../src/engine/merged-checks.ts';
import type { Event } from '../../src/schemas/events.ts';
import { checkRecipes, stepBatch } from '../helpers/check-batches.ts';
import { eventBuilders } from '../helpers/events.ts';
import { judgedLog, judgedNow } from '../helpers/judged-checks-log.ts';
import {
  baseChecked,
  firstHead,
  fixPullRequest,
  openedOnTap,
  secondHead,
  slotRecord,
} from '../helpers/open-pull-request.ts';

const second = 'https://github.com/acme/api/pull/13';

describe('the slot of a merged tree run that serve stopped (ADR 1448)', () => {
  const stores: EventStore[] = [];
  afterEach(() => {
    for (const store of stores.splice(0)) store.close();
  });

  it('keeps the slot taken and writes no record when the run ends with the stop of serve', async () => {
    const opened = judgedLog(openedOnTap('m1'));
    stores.push(opened.store);
    const slots = checkSlots(checkRecipes, 1) ?? assert.fail('a cap');
    let started = false;
    const merged = createMergedChecks({
      log: opened.log,
      clock: () => judgedNow,
      run: (_due, signal) =>
        new Promise<MergedCheckEnd>((resolve) => {
          started = true;
          signal.addEventListener('abort', () => resolve({ kind: 'stopped' }), { once: true });
        }),
      failed: (what, error) => assert.fail(`${what}: ${String(error)}`),
      slots,
    });
    merged.due({
      batchId: 'm1',
      pullRequest: 'https://github.com/acme/api/pull/12',
      branch: 'main',
      tip: 'e'.repeat(40),
      head: firstHead,
      checked: 0,
    });
    const serve = new AbortController();
    merged.poll(serve.signal);
    assert.equal(started, true);
    const before = opened.log.state().batches.get('m1')?.baseCheckSlot;
    assert.equal(before?.phase, 'taken');

    serve.abort();
    await merged.settled();

    assert.deepStrictEqual(opened.log.state().batches.get('m1')?.baseCheckSlot, before);
    assert.equal(runningChecks(opened.log.state(), slots), 1);
  });
});

describe('the slot a killed serve left, found again by a restarted serve (ADR 1468)', () => {
  const stores: EventStore[] = [];
  afterEach(() => {
    for (const store of stores.splice(0)) store.close();
  });

  const live = new AbortController().signal;
  const slots = checkSlots(checkRecipes, 1) ?? assert.fail('a cap');
  const green = { batchId: 'c2', stepId: 'green', attempt: 1 };
  const left = [
    ...stepBatch('c2', { deadlineAt: '2026-10-15T13:00:00.000Z' }),
    ...openedOnTap('m1'),
    slotRecord('m1', 'taken', '2026-10-15T12:55:00.000Z'),
  ];

  /** A serve that just started over `events`: its merged checks have no run, and none is queued. */
  const restarted = (events: readonly Event[]) => {
    const opened = judgedLog(events);
    stores.push(opened.store);
    const merged = createMergedChecks({
      log: opened.log,
      clock: () => judgedNow,
      run: () => assert.fail('a run started'),
      failed: (what, error) => assert.fail(`${what}: ${String(error)}`),
      slots,
    });
    return { merged, state: () => opened.log.state() };
  };

  const records: [string, Event][] = [
    ['a moved branch', baseChecked('m1', firstHead, undefined, { branchMoved: secondHead })],
    ['a conflict', baseChecked('m1', firstHead, undefined, { conflicts: ['src/a.ts'] })],
  ];
  for (const [name, record] of records) {
    it(`frees the slot at once when the intake pass finds ${name} after the restart`, async () => {
      const { merged, state } = restarted([...left, record]);
      assert.equal(runningChecks(state(), slots), 1);
      merged.poll(live);
      await merged.settled();
      assert.equal(runningChecks(state(), slots), 0);
    });

    it(`starts a waiting check on the slot a killed serve left once it finds ${name}`, async () => {
      const { merged, state } = restarted([...left, record]);
      assert.equal(waitsForSlot(state(), slots, green), true);
      merged.poll(live);
      await merged.settled();
      assert.equal(waitsForSlot(state(), slots, green), false);
    });
  }

  it('keeps the slot of a pull request that is still due when serve restarts, until it lapses', async () => {
    const { merged, state } = restarted(left);
    merged.poll(live);
    await merged.settled();
    assert.equal(runningChecks(state(), slots), 1);
    assert.equal(waitsForSlot(state(), slots, green), true);
  });

  it('keeps the slot of its pull request when the intake pass finds another pull request moved', async () => {
    const { merged, state } = restarted([
      ...left,
      eventBuilders['batch.on_tap']({ batchId: 'm1', pullRequests: [fixPullRequest, second] }),
      slotRecord('m1', 'taken', '2026-10-15T12:55:00.000Z'),
      baseChecked('m1', firstHead, undefined, { branchMoved: secondHead }, second),
    ]);
    merged.poll(live);
    await merged.settled();
    assert.equal(runningChecks(state(), slots), 1);
  });
});
