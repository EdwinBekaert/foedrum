// `foedrum status` still shows the mark of a finished batch whose effects keep failing, and says
// "1 finished batch" in the singular.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatStatus } from '../../src/cli/status.ts';
import { type Batch, emptyState, type Failing, type State } from '../../src/engine/fold.ts';

const failing: Failing = {
  pass: 'effects',
  summary: 'the status comment could not be written',
  since: '2026-11-06T11:00:00.000Z',
};
const done = (id: string, issue: number, fields: Partial<Batch> = {}): Batch => ({
  id,
  issue,
  lane: { kind: 'on_tap', pullRequests: [] },
  steps: new Map(),
  rewinds: [],
  ...fields,
});
const stateOf = (...batches: readonly Batch[]): State => ({
  ...emptyState,
  batches: new Map(batches.map((one) => [one.id, one])),
});

describe('foedrum status with a finished batch that has a mark', () => {
  it('lists the finished batch that has a mark, with its mark, and hides the one that has none', () => {
    const text = formatStatus(stateOf(done('1-1', 1, { failing }), done('2-1', 2)));
    assert.match(text, /^1 batch$/m);
    assert.match(text, /1-1 .*done.*failing in effects since 2026-11-06 11:00 UTC/);
    assert.doesNotMatch(text, /2-1/);
  });

  it('counts only the finished batches it hides, in the singular for one', () => {
    const text = formatStatus(stateOf(done('1-1', 1, { failing }), done('2-1', 2)));
    assert.match(text, /^1 finished batch \(foedrum status --all\)$/m);
  });
});
