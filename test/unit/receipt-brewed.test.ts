// What the pull request's one line counts of a batch whose receipt did not measure its time (#1200,
// ADR 0451): a session without a duration adds nothing to the brewers' time, and the rest still counts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Batch } from '../../src/engine/fold.ts';
import { brewedOf } from '../../src/engine/receipt.ts';
import { Receipt } from '../../src/schemas/events.ts';

const at = '2026-10-24T09:00:00.000Z';
const receipt = (more: Partial<Receipt> = {}): Receipt =>
  Receipt.parse({
    complete: true,
    durationMs: 158_000,
    turns: 31,
    edits: 4,
    toolErrors: 0,
    denied: [],
    ...more,
  });
const finished = (attempt: number, seen: Receipt) =>
  ({
    phase: 'finished',
    attempt,
    deadlineAt: at,
    startedAt: at,
    finishedAt: at,
    outcome: { kind: 'failed', retryable: true, reason: 'crash' },
    receipt: seen,
  }) as const;
const batchOf = (...receipts: Receipt[]): Batch => ({
  id: '7-1',
  issue: 7,
  recipe: { name: 'nip', reason: 'label', source: 'label' },
  lane: { kind: 'brewing' },
  steps: new Map(
    receipts.map((seen, index) => [
      `step${index}`,
      {
        id: `step${index}`,
        attempts: new Map([[1, finished(1, seen)]]),
        inputs: [],
      },
    ]),
  ),
  rewinds: [],
  path: receipts.map((_, index) => ({ stepId: `step${index}`, attempt: 1 })),
});

describe('brewedOf of a receipt without a duration', () => {
  it('adds nothing to the brewers time for a session that did not measure it, and counts the rest', () => {
    const unmeasured = receipt();
    delete unmeasured.durationMs;
    assert.deepEqual(brewedOf(batchOf(receipt({ durationMs: 60_000 }), unmeasured)), {
      attempts: 2,
      brewersMs: 60_000,
    });
  });

  it('still has a brewers time of zero when its only session did not measure it', () => {
    const unmeasured = receipt();
    delete unmeasured.durationMs;
    assert.deepEqual(brewedOf(batchOf(unmeasured)), { attempts: 1, brewersMs: 0 });
  });
});
