// The end of a person's hold: the intake pass that finds the held pull request ready records
// Foedrum's ready mark again. The command log is the real one on a store in memory, and no code
// host is asked.

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { CommandLog } from '../../src/engine/command-log.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { mergeWaits, type Unready } from '../../src/engine/merge-wait.ts';
import {
  draftHeld,
  readyForReviewEffects,
  recordDraftHolds,
} from '../../src/engine/ready-for-review.ts';
import { statusEffects } from '../../src/engine/status-comment.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { judgedLog, judgedNow, recorded } from '../helpers/judged-checks-log.ts';
import {
  baseChecked,
  baseTip,
  briefed,
  briefMarked,
  checksFinished,
  checksPending,
  failedCheck,
  firstHead,
  fixPullRequest,
  fixRound,
  heldDraft,
  openedDraftlessOnTap,
  openedOnTap,
  passedCheck,
  pushed,
  readyOnTap,
  secondHead,
  theirHead,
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
    const look = (draft: boolean, meanwhile: () => void = () => {}): Promise<void> =>
      recordDraftHolds(
        {
          log,
          drafts: {
            isDraft: async (url) => {
              asked.push(url);
              meanwhile();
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

  it('leaves one ready by its verdict ready after a push that pushed nothing, and marks a draft once a later push moves its head', () => {
    const passed = [...openedOnTap(), checksFinished('b1', firstHead, [passedCheck])];
    const verdict = eventBuilders['pull_request.verdict_given']({
      batchId: 'b1',
      pullRequest: fixPullRequest,
      head: firstHead,
    });
    const { log, due } = logOf([
      ...briefed(passed, { awaitsVerdict: true }),
      verdict,
      briefMarked('ready', { ready: true }),
      pushed('b1', secondHead, 2, { empty: true }),
    ]);
    assert.deepStrictEqual(due(), []);

    const later = pushed('b1', 'f'.repeat(40), 3);
    assert.ok(later.type === 'effect.applied');
    assert.equal(log.issue({ kind: 'record', event: later }, judgedNow).kind, 'accepted');
    assert.deepStrictEqual(due(), [{ batchId: 'b1', effect: 'brief.1.draft.1' }]);
  });

  it('marks no draft of an ended pull request whose latest brief waits for a verdict', () => {
    const passed = [...openedOnTap(), checksFinished('b1', firstHead, [passedCheck])];
    const { due } = logOf([
      ...briefed(passed, { awaitsVerdict: true }),
      briefMarked('ready', { ready: true }),
      eventBuilders['pull_request.ended']({
        batchId: 'b1',
        pullRequest: fixPullRequest,
        state: 'merged',
      }),
    ]);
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

  describe('beside it, a draft of Foedrum’s own after a push that pushed nothing', () => {
    /** `readyOnTap`, which Foedrum turned back while its checks ran again, and then they passed. */
    const turnedBack = (result: Record<string, true> = { draft: true }): Event[] => [
      ...readyOnTap(),
      checksPending('b1', firstHead),
      briefMarked('draft', result),
      checksFinished('b1', firstHead, [passedCheck]),
    ];
    const empty = pushed('b1', secondHead, 2, { empty: true });

    /** What `mergeWaits` says the pull request of `b1` waits for. */
    const waitOf = (log: CommandLog): Unready | undefined => {
      const state = log.state();
      const batch = state.batches.get('b1') ?? assert.fail('no batch b1');
      return mergeWaits(state, batch).get(fixPullRequest);
    };

    /** A look that finds the draft ready records that, and no surface calls it a draft after. */
    const recordsReady = async (events: readonly Event[]) => {
      const opened = logOf(events);
      const { log, asked, look, held } = opened;
      assert.equal(waitOf(log), 'draft');
      const before = store.lastEventId();
      await look(false);
      assert.deepStrictEqual(asked, [fixPullRequest]);
      assert.deepStrictEqual(
        store
          .eventsAfter(before)
          .map(({ event }) => (event.type === 'effect.applied' ? event.result : event.type)),
        [{ ready: true }],
      );
      assert.equal(waitOf(log), undefined);
      assert.equal(held(), false);
      return opened;
    };

    for (const [word, more] of [
      ['empty', { empty: true }],
      ['refused', { refused: found }],
    ] as const) {
      it(`records the ready mark of one Foedrum turned back once it is ready, the push ${word}`, async () => {
        await recordsReady([...turnedBack(), pushed('b1', secondHead, 2, more)]);
      });
    }

    it('records the ready mark of one opened as a draft that never had a merge brief, whose Next line then says not to mark it ready', async () => {
      const { log } = await recordsReady([...openedOnTap(), empty]);
      let body = '';
      const effects = statusEffects({
        brewery: 'acme/brewery',
        comments: {
          find: async () => undefined,
          read: async () => undefined,
          create: async (_repo, _issue, text) => {
            body = text;
            return 1;
          },
          edit: async () => 'edited',
        },
        recipes: fakeRecipes({ ale: fakeRecipe({ steps: ['plan'], pullRequests: [] }) }),
        clock: () => judgedNow,
      });
      const [key] = effects.due(log.state(), 'b1');
      assert.ok(key);
      await effects.target.apply(effectKey.encode(key));
      const next = body.split('\n').find((line) => line.startsWith('Next:')) ?? '';
      assert.match(next, /review and merge it without a merge brief/);
      assert.doesNotMatch(next, /mark .*ready/);
    });

    it('records nothing while it is still a draft', async () => {
      const { asked, look, held } = logOf([...turnedBack(), empty]);
      const before = store.lastEventId();
      await look(true);
      assert.deepStrictEqual(asked, [fixPullRequest]);
      assert.equal(store.lastEventId(), before);
      assert.equal(held(), false);
    });

    /** Records a later round's push, which moves the head of the pull request. */
    const moveHead = (log: CommandLog): void => {
      const later = pushed('b1', 'f'.repeat(40), 3);
      assert.ok(later.type === 'effect.applied');
      assert.equal(log.issue({ kind: 'record', event: later }, judgedNow).kind, 'accepted');
    };

    it('turns it back into a draft once a later push moves its head after that ready mark', async () => {
      const { log, look, due } = logOf([...turnedBack(), empty]);
      await look(false);
      moveHead(log);
      assert.deepStrictEqual(due(), [{ batchId: 'b1', effect: 'brief.1.draft.2' }]);
    });

    it('records no ready mark when a push moves the head while the code host answers', async () => {
      const { log, asked, look } = logOf([...turnedBack(), empty]);
      let meanwhile = 0;
      await look(false, () => {
        moveHead(log);
        meanwhile = store.lastEventId();
      });
      assert.deepStrictEqual(asked, [fixPullRequest]);
      assert.equal(store.lastEventId(), meanwhile);
    });

    const unread: readonly (readonly [string, Event[]])[] = [
      ['the latest push pushed something', [...turnedBack(), pushed('b1', secondHead, 2)]],
      [
        'the pull request ended',
        [
          ...turnedBack(),
          empty,
          eventBuilders['pull_request.ended']({
            batchId: 'b1',
            pullRequest: fixPullRequest,
            state: 'merged',
          }),
        ],
      ],
      [
        'someone else pushed to its branch',
        [...turnedBack(), empty, baseChecked('b1', firstHead, baseTip, { branchMoved: theirHead })],
      ],
      ['Foedrum marked it ready and no draft since', [...readyOnTap(), empty]],
      ['its repository has no drafts, so it opened ready', [...openedDraftlessOnTap(), empty]],
      [
        'its repository had no drafts to turn it back into',
        [...turnedBack({ draftless: true }), empty],
      ],
    ];
    for (const [when, events] of unread) {
      it(`reads nothing of it when ${when}`, async () => {
        const { asked, look } = logOf(events);
        const before = store.lastEventId();
        await look(false);
        assert.deepStrictEqual(asked, []);
        assert.equal(store.lastEventId(), before);
      });
    }
  });
});
