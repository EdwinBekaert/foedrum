// A later round's push the remote refused, or a push that found the branch held, left the pull
// request's head where it was: the merge brief on that head is not outdated (ADR 0507, ADR 0229).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectKey } from '../../src/engine/effect-key.ts';
import { type Batch, emptyState, type State } from '../../src/engine/fold.ts';
import { briefKey, outdatedBriefs } from '../../src/engine/merge-brief.ts';
import { pushKey } from '../../src/engine/pull-request.ts';

const head = 'a'.repeat(40);
const later = 'b'.repeat(40);
const url = 'https://github.com/acme/web/pull/12';

const batch: Batch = {
  id: 'web-7',
  issue: 1,
  lane: { kind: 'cancelled', by: 'me', via: 'terminal' },
  steps: new Map(),
  rewinds: [],
};

const withPush = (second: Record<string, unknown>): State => ({
  ...emptyState,
  effects: new Map<string, unknown>([
    [
      effectKey.encode(briefKey('web-7', 1)),
      { comment: 101, pullRequest: url, head, digest: '0123456789abcdef' },
    ],
    [effectKey.encode(pushKey('web-7', 1)), { branch: 'foedrum/web-7', commit: head, from: 'x' }],
    [
      effectKey.encode(pushKey('web-7', 2)),
      { branch: 'foedrum/web-7', commit: later, from: 'y', ...second },
    ],
  ]),
});

describe('outdatedBriefs: a later round that pushed nothing (ADR 0507)', () => {
  it('hides the brief when the later round pushed another commit', () => {
    assert.equal(outdatedBriefs(withPush({}), batch).length, 1);
  });

  it('hides nothing when the remote refused the later round', () => {
    const rejected = '! [remote rejected] bbbb -> foedrum/web-7 (pre-receive hook declined)';
    assert.deepEqual(outdatedBriefs(withPush({ rejected }), batch), []);
  });

  it('hides nothing when the later round found the branch held', () => {
    const held = { tip: 'c'.repeat(40), pullRequest: url };
    assert.deepEqual(outdatedBriefs(withPush({ held }), batch), []);
  });
});
