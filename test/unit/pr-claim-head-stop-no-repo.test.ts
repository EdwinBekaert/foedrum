// The stop of a moved head on a batch whose record names no repository: both surfaces still say the
// issue number, with nothing before it. A Stuck batch built by hand; no store.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { stuckOn } from '../../src/cli/status.ts';
import type { Batch } from '../../src/engine/fold.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import type { StuckReason } from '../../src/schemas/events.ts';
import { APPROVED_HEAD, MOVED_HEAD } from '../helpers/pull-request-claim.ts';
import { partsOf, stuckBatch } from '../helpers/stuck-reasons.ts';

const stop: StuckReason = {
  kind: 'head_moved',
  stepId: 'plan',
  approved: APPROVED_HEAD,
  now: MOVED_HEAD,
};
const batch: Batch = stuckBatch(stop, ['cancel'], { id: 'web-7', issue: 7 });
const short = (sha: string): string => sha.slice(0, 8);

describe('the stop of a moved head on a batch with no repository', () => {
  it('names the issue number alone in foedrum status', () => {
    assert.equal(
      stuckOn(stop, 'web-7', batch),
      `the head of #7 moved at plan after its approval: ${short(APPROVED_HEAD)} was approved, ${short(MOVED_HEAD)} is there now`,
    );
  });

  it('names the commits and a link with no repository in the status comment', () => {
    const { happened } = partsOf(renderStatus(batch, undefined, { called: 'web-7' }).split('\n'));
    assert.ok(happened?.includes('<https://github.com//pull/7>'), happened);
    assert.ok(happened?.includes(`from ${short(APPROVED_HEAD)} to ${short(MOVED_HEAD)}`), happened);
  });
});
