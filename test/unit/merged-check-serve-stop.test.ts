// A merged-tree run that serve's own stop ended (ADR 1448): it writes no record of its slot, which
// lapses with its deadline as ADR 0539 says. The command log is the real one on a store in memory.

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { checkSlots, runningChecks } from '../../src/engine/check-slots.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { createMergedChecks, type MergedCheckEnd } from '../../src/engine/merged-checks.ts';
import { checkRecipes } from '../helpers/check-batches.ts';
import { judgedLog, judgedNow } from '../helpers/judged-checks-log.ts';
import { firstHead, openedOnTap } from '../helpers/open-pull-request.ts';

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
