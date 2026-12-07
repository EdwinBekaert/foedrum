// The slot of a merged-tree run whose batch a person cancelled while the run ran (ADR 1468): a
// cancelled batch's slot counts for nothing at once, so its run's stop writes no release, and the
// log refuses one. The command log is the real one on a store in memory.

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { checkSlots, runningChecks } from '../../src/engine/check-slots.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { createMergedChecks, type MergedCheckEnd } from '../../src/engine/merged-checks.ts';
import { checkRecipes } from '../helpers/check-batches.ts';
import { eventBuilders } from '../helpers/events.ts';
import { judgedLog, judgedNow } from '../helpers/judged-checks-log.ts';
import { firstHead, fixPullRequest, openedOnTap } from '../helpers/open-pull-request.ts';

describe('the slot of a run whose batch was cancelled (ADR 1468)', () => {
  const stores: EventStore[] = [];
  afterEach(() => {
    for (const store of stores.splice(0)) store.close();
  });

  const live = new AbortController().signal;

  const cancelledWhileRunning = async () => {
    const opened = judgedLog(openedOnTap('m1'));
    stores.push(opened.store);
    const slots = checkSlots(checkRecipes, 1) ?? assert.fail('a cap');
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
    merged.due({
      batchId: 'm1',
      pullRequest: fixPullRequest,
      branch: 'main',
      tip: 'e'.repeat(40),
      head: firstHead,
      checked: 0,
    });
    merged.poll(live);
    assert.equal(runningChecks(opened.log.state(), slots), 1);
    opened.store.withTransaction((tx) => {
      tx.append(
        eventBuilders['batch.cancelled']({
          batchId: 'm1',
          by: 'ann',
          via: 'terminal',
          at: judgedNow.toISOString(),
        }),
      );
    });
    return { merged, calls, slots, log: opened.log, store: opened.store };
  };

  it('counts no slot as soon as its batch is cancelled, and writes no release when the run stops', async () => {
    const { merged, calls, slots, log, store } = await cancelledWhileRunning();
    assert.equal(runningChecks(log.state(), slots), 0);
    merged.poll(live);
    calls[0]?.({ kind: 'stopped' });
    await merged.settled();
    const phases = store
      .eventsAfter(0)
      .flatMap(({ event }) => (event.type === 'pull_request.base_check_slot' ? [event.phase] : []));
    assert.deepStrictEqual(phases, ['waits', 'taken']);
  });

  it('refuses the release of a cancelled batch', async () => {
    const { log } = await cancelledWhileRunning();
    const decision = log.issue(
      {
        kind: 'record',
        event: eventBuilders['pull_request.base_check_slot']({
          batchId: 'm1',
          pullRequest: fixPullRequest,
          phase: 'released',
          deadlineAt: '2026-10-15T12:55:00.000Z',
        }),
      },
      judgedNow,
    );
    assert.equal(decision.kind, 'refused');
  });
});
