// `foedrum status --watch` (ADR 0520): the line under a batch's row names a pull request whose URL
// is not a GitHub pull request URL as it is, since no repository or number can be read from it.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { issueLine } from '../../src/cli/status-watch.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';

const opened = (url: string): Event[] => [
  {
    type: 'batch.ordered',
    batchId: '12-1',
    order: { issue: 12 },
    routeBy: '2026-12-31T00:00:00.000Z',
  },
  {
    type: 'effect.applied',
    key: effectKey.encode({ batchId: '12-1', effect: 'pull_request' }),
    result: url,
  },
];

describe('foedrum status --watch: a pull request URL the board cannot read', () => {
  it('names it by its URL, as it is', () => {
    const state = fold(opened('https://git.example.com/merge_requests/5'));
    const batch = state.batches.get('12-1') ?? assert.fail('no batch');
    assert.equal(issueLine(state, batch), '  PR https://git.example.com/merge_requests/5');
  });

  it('names a GitHub one by its repository and number', () => {
    const state = fold(opened('https://github.com/acme/app/pull/40'));
    const batch = state.batches.get('12-1') ?? assert.fail('no batch');
    assert.equal(issueLine(state, batch), '  PR acme/app#40');
  });
});
