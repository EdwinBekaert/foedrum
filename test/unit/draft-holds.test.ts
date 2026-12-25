// What an intake pass records of a pull request Foedrum marked ready that it finds a draft again:
// the command log is the real one on a store in memory, and no code host is asked.

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { draftHeld, recordDraftHolds } from '../../src/engine/ready-for-review.ts';
import type { Recipes } from '../../src/engine/recipes.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { judgedLog, judgedNow } from '../helpers/judged-checks-log.ts';
import { fixPullRequest, OPEN, readyOnTap } from '../helpers/open-pull-request.ts';

/** The batch's recipe with no way back from its pull request, so a review starts no fix round. */
const noWayBack = fakeRecipes({
  ale: fakeRecipe({
    steps: ['plan', OPEN],
    actions: { [OPEN]: 'openPullRequest' },
    pullRequests: [],
  }),
});
const reviewed = eventBuilders['pull_request.reviews_read']({
  batchId: 'b1',
  pullRequest: fixPullRequest,
  reviews: [{ id: 81, by: 'ann', body: 'Name the flag.', comments: [] }],
});

describe("recording a person's hold of a pull request marked ready", () => {
  let store: EventStore;
  afterEach(() => store.close());

  /**
   * One look at the pull request of `events`, which the code host answers is a draft once
   * `meanwhile` ran; what was asked and whether a hold is recorded.
   */
  const look = async (
    events: readonly Event[],
    options: {
      meanwhile?: (log: ReturnType<typeof judgedLog>['log'], pass: AbortController) => void;
      recipes?: Recipes;
      signal?: AbortSignal;
    } = {},
  ) => {
    const opened = judgedLog(events);
    store = opened.store;
    const { log } = opened;
    const asked: string[] = [];
    const pass = new AbortController();
    await recordDraftHolds(
      {
        log,
        drafts: {
          isDraft: async (url) => {
            asked.push(url);
            options.meanwhile?.(log, pass);
            return true;
          },
        },
        recipes: options.recipes,
        clock: () => judgedNow,
        failed: (what) => assert.fail(what),
      },
      options.signal ?? pass.signal,
    );
    return { asked, held: draftHeld(log.state(), 'b1') };
  };

  it('records the draft it finds as held', async () => {
    assert.deepStrictEqual(await look(readyOnTap()), { asked: [fixPullRequest], held: true });
  });

  it('records one of a pull request Foedrum turned back and marked ready again', async () => {
    const turnedBack = eventBuilders['effect.applied']({
      key: effectKey.encode({ batchId: 'b1', effect: 'brief.1.draft.1' }),
      result: { draft: true },
    });
    const readyAgain = eventBuilders['effect.applied']({
      key: effectKey.encode({ batchId: 'b1', effect: 'brief.1.ready.2' }),
      result: { ready: true },
    });
    const found = await look([...readyOnTap(), turnedBack, readyAgain]);
    assert.deepStrictEqual(found, { asked: [fixPullRequest], held: true });
  });

  it('asks nothing once the pass is given up', async () => {
    const found = await look(readyOnTap(), { signal: AbortSignal.abort() });
    assert.deepStrictEqual(found, { asked: [], held: false });
  });

  it('records nothing for a pass given up while the code host answered', async () => {
    const found = await look(readyOnTap(), { meanwhile: (_log, pass) => pass.abort() });
    assert.deepStrictEqual(found, { asked: [fixPullRequest], held: false });
  });

  it('records no hold of a draft Foedrum marked while the code host answered', async () => {
    const found = await look(readyOnTap(), {
      meanwhile: (log) => {
        const event = eventBuilders['effect.applied']({
          key: effectKey.encode({ batchId: 'b1', effect: 'brief.1.draft.1' }),
          result: { draft: true },
        });
        assert.equal(log.issue({ kind: 'record', event }, judgedNow).kind, 'accepted');
      },
    });
    assert.deepStrictEqual(found, { asked: [fixPullRequest], held: false });
  });

  it('records it past a recorded review when the recipe has no way back', async () => {
    const found = await look([...readyOnTap(), reviewed], { recipes: noWayBack });
    assert.deepStrictEqual(found, { asked: [fixPullRequest], held: true });
  });

  it('asks nothing of one a recorded review is about to send back', async () => {
    const found = await look([...readyOnTap(), reviewed]);
    assert.deepStrictEqual(found, { asked: [], held: false });
  });

  it('reports a hold refused because another writer took its key first', async () => {
    const opened = judgedLog(readyOnTap());
    store = opened.store;
    const { log } = opened;
    const event = eventBuilders['effect.applied']({
      key: effectKey.encode({ batchId: 'b1', effect: 'brief.1.draft.1' }),
      result: { draft: true },
    });
    const failures: string[] = [];
    await recordDraftHolds(
      {
        log: {
          state: log.state,
          issue: (command, now) => {
            log.issue({ kind: 'record', event }, now);
            return log.issue(command, now);
          },
        },
        drafts: { isDraft: async () => true },
        clock: () => judgedNow,
        failed: (what) => failures.push(what),
      },
      new AbortController().signal,
    );
    assert.deepStrictEqual(failures, [`recording the draft state of ${fixPullRequest}`]);
    assert.equal(draftHeld(log.state(), 'b1'), false);
  });
});
