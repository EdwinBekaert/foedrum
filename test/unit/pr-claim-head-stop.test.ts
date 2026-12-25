// What a person reads of the stop a moved head makes (`head_moved`): the sentence of what happened
// on each surface, what they decide, the one option they have, and how the stop is counted. A
// Stuck batch built by hand; no store.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { stuckOn } from '../../src/cli/status.ts';
import { formatStuck } from '../../src/cli/stuck.ts';
import { batchState } from '../../src/engine/batch-state.ts';
import { calledAs } from '../../src/engine/claim-orders.ts';
import { stuckOptions } from '../../src/engine/decide.ts';
import type { Batch } from '../../src/engine/fold.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import { stopFingerprint } from '../../src/engine/stop-fingerprint.ts';
import { stuckLines } from '../../src/engine/stuck-text.ts';
import type { StuckReason } from '../../src/schemas/events.ts';
import { APPROVED_HEAD, claimOrigin, MOVED_HEAD } from '../helpers/pull-request-claim.ts';
import { blockOf, partsOf, stateOf, stuckBatch } from '../helpers/stuck-reasons.ts';

const stop: StuckReason = {
  kind: 'head_moved',
  stepId: 'plan',
  approved: APPROVED_HEAD,
  now: MOVED_HEAD,
};
const batch: Batch = stuckBatch(stop, ['cancel'], {
  id: 'web-7',
  issue: 7,
  repo: 'acme/web',
  claimedPullRequest: claimOrigin(APPROVED_HEAD),
});
const state = stateOf(batch);
const called = calledAs(state, batch);
/** The first eight characters of a sha, which is how every surface names a commit. */
const short = (sha: string): string => sha.slice(0, 8);

describe('the stop of a moved head', () => {
  it('offers a cancel and nothing else: a retry would read the same moved head', () => {
    assert.deepStrictEqual(stuckOptions(stop), ['cancel']);
    assert.deepStrictEqual(
      stuckLines(stop, ['cancel'], called).map(({ command }) => command),
      [`foedrum cancel ${called}`],
    );
  });

  it('is counted by its kind and its step, never by the commits', () => {
    assert.equal(stopFingerprint(stop), 'head_moved:plan');
    assert.equal(
      stopFingerprint({ ...stop, approved: MOVED_HEAD, now: APPROVED_HEAD }),
      'head_moved:plan',
    );
  });

  it('is a stop a person looks at, which no answer ends', () => {
    assert.deepStrictEqual(batchState(batch), { kind: 'waiting', for: { kind: 'failure' } });
  });

  it('names the pull request, the step and both commits in foedrum status', () => {
    assert.equal(
      stuckOn(stop, called, batch),
      `the head of acme/web#7 moved at plan after its approval: ${short(APPROVED_HEAD)} was approved, ${short(MOVED_HEAD)} is there now`,
    );
  });

  it('names the pull request, the step and both commits in the status comment', () => {
    const { happened } = partsOf(renderStatus(batch, undefined, { called }).split('\n'));
    assert.ok(happened?.includes('<https://github.com/acme/web/pull/7>'), happened);
    assert.ok(happened?.includes('plan'), happened);
    assert.ok(happened?.includes(short(APPROVED_HEAD)), happened);
    assert.ok(happened?.includes(short(MOVED_HEAD)), happened);
  });

  it('tells in foedrum stuck what to decide, the one option and what to read', () => {
    const parts = partsOf(blockOf(formatStuck(state), batch.id));
    assert.match(parts.decide ?? '', /end the batch, then order it again/);
    assert.deepStrictEqual(parts.options, [`foedrum cancel ${called} (end the batch)`]);
    assert.match(parts.cannotTell ?? '', /read the pull request above/);
  });
});
