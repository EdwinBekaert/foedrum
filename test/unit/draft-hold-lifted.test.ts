// The end of a person's hold: the intake pass that finds the held pull request ready records
// Foedrum's ready mark again. The command log is the real one on a store in memory, and no code
// host is asked.

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { EventStore } from '../../src/engine/event-store.ts';
import {
  draftHeld,
  readyForReviewEffects,
  recordDraftHolds,
} from '../../src/engine/ready-for-review.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { judgedLog, judgedNow, recorded } from '../helpers/judged-checks-log.ts';
import {
  checksFinished,
  failedCheck,
  firstHead,
  fixPullRequest,
  fixRound,
  heldDraft,
  pushed,
  readyOnTap,
  secondHead,
} from '../helpers/open-pull-request.ts';

describe("lifting a person's hold of a pull request", () => {
  let store: EventStore;
  afterEach(() => store.close());

  /** The log of `events`, and one look at its draft states, which the code host answers `draft`. */
  const logOf = (events: readonly Event[]) => {
    const opened = judgedLog(events);
    store = opened.store;
    const { log } = opened;
    const asked: string[] = [];
    const look = (draft: boolean): Promise<void> =>
      recordDraftHolds(
        {
          log,
          drafts: {
            isDraft: async (url) => {
              asked.push(url);
              return draft;
            },
          },
          clock: () => judgedNow,
          failed: (what) => assert.fail(what),
        },
        new AbortController().signal,
      );
    /** The draft marks the driver would apply now. */
    const due = () =>
      readyForReviewEffects({
        host: { isDraft: async () => false, markReady: async () => {}, markDraft: assert.fail },
      }).due(log.state(), 'b1');
    return { log, asked, look, due, held: () => draftHeld(log.state(), 'b1') };
  };

  it('lifts the hold once the person marks it ready, so failing checks turn it back into a draft', async () => {
    const { log, look, due, held } = logOf(readyOnTap());
    await look(true);
    assert.equal(held(), true);
    await look(false);
    assert.equal(held(), false);
    recorded(log, checksFinished('b1', firstHead, [failedCheck]));
    assert.deepStrictEqual(due(), [{ batchId: 'b1', effect: 'brief.1.draft.2' }]);
  });

  it('keeps the hold while the pull request is still a draft', async () => {
    const { asked, look, held } = logOf(heldDraft());
    await look(true);
    assert.deepStrictEqual(asked, [fixPullRequest]);
    assert.equal(held(), true);
  });

  it('lifts the hold while the batch brews a fix round', async () => {
    const { log, look, held } = logOf([
      ...heldDraft(),
      checksFinished('b1', firstHead, [failedCheck]),
      ...fixRound('b1', firstHead, 'd'.repeat(40)).slice(0, 1),
    ]);
    assert.equal(log.state().batches.get('b1')?.lane.kind, 'brewing');
    await look(false);
    assert.equal(held(), false);
  });

  const found = [{ commit: secondHead, place: 'src/a.ts', line: 1, kind: 'a GitHub token' }];
  for (const [word, more] of [
    ['empty', { empty: true }],
    ['refused', { refused: found }],
  ] as const) {
    it(`lifts the hold of a pull request whose latest push pushed nothing: ${word}`, async () => {
      const { asked, look, due, held } = logOf([...heldDraft(), pushed('b1', secondHead, 2, more)]);
      await look(false);
      assert.deepStrictEqual(asked, [fixPullRequest]);
      assert.equal(held(), false);
      // No brief can come after such a push, so a draft mark would leave it a draft for good.
      assert.deepStrictEqual(due(), []);
    });
  }

  it('marks no draft of a ready pull request never held whose latest push pushed nothing', () => {
    const { due } = logOf([...readyOnTap(), pushed('b1', secondHead, 2, { empty: true })]);
    assert.deepStrictEqual(due(), []);
  });

  it('marks a draft once a push moves the head after an empty one: regression test', () => {
    const { due } = logOf([
      ...readyOnTap(),
      pushed('b1', secondHead, 2, { empty: true }),
      pushed('b1', 'f'.repeat(40), 3),
    ]);
    assert.deepStrictEqual(due(), [{ batchId: 'b1', effect: 'brief.1.draft.1' }]);
  });

  it('asks nothing of a held pull request whose branch a round found gone: regression test', async () => {
    const gone = pushed('b1', secondHead, 2, { gone: true });
    const { asked, look, held } = logOf([...heldDraft(), gone]);
    await look(false);
    assert.deepStrictEqual(asked, []);
    assert.equal(held(), true);
  });

  it('asks nothing of a held pull request that ended', async () => {
    const merged = eventBuilders['pull_request.ended']({
      batchId: 'b1',
      pullRequest: fixPullRequest,
      state: 'merged',
    });
    const { asked, look, held } = logOf([...heldDraft(), merged]);
    await look(false);
    assert.deepStrictEqual(asked, []);
    assert.equal(held(), true);
  });
});
