// Which pull request is still a batch's own, whatever its latest push did: the fold alone.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { ownPullRequestOf } from '../../src/engine/pull-request.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fixPullRequest, heldDraft } from '../helpers/open-pull-request.ts';

describe("a batch's own pull request", () => {
  const ownAfter = (events: readonly Event[]): string | undefined => {
    const state = fold(events);
    const batch = state.batches.get('b1');
    assert.ok(batch);
    return ownPullRequestOf(state, batch);
  };

  it('is none for a batch that neither brews nor is on tap with it', () => {
    const cancelled = eventBuilders['batch.cancelled']({
      batchId: 'b1',
      at: '2026-10-15T12:00:00.000Z',
    });
    const onTapWithout = eventBuilders['batch.on_tap']({ batchId: 'b1', pullRequests: [] });
    assert.equal(ownAfter(heldDraft()), fixPullRequest);
    assert.equal(ownAfter([...heldDraft(), cancelled]), undefined);
    assert.equal(ownAfter([...heldDraft(), onTapWithout]), undefined);
  });
});
