// What an open pull request waits for, at the edges: a head someone else moved on from, a push that
// left the pull request as it was, one not ready beside another, and a draft a person holds in the
// status comment's list. Folded events; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { statusRow } from '../../src/cli/status.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Recipes } from '../../src/engine/recipes.ts';
import { statusEffects } from '../../src/engine/status-comment.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import {
  baseChecked,
  baseTip,
  checksFinished,
  firstHead,
  fixPullRequest,
  heldDraft,
  openedOnTap,
  passedCheck,
  pushed,
  readyOnTap,
  theirHead,
} from '../helpers/open-pull-request.ts';

const detailOf = (events: readonly Event[], recipes?: () => Recipes): string => {
  const state = fold(events);
  const batch = state.batches.get('b1') ?? assert.fail('no batch b1');
  return statusRow(state, batch, new Map(), undefined, undefined, recipes)[3] ?? '';
};
const merge = `merge a pull request: ${fixPullRequest}`;
const elsewhere = `look at a pull request someone else pushed to: ${fixPullRequest}`;
/** `b1`, ready, whose head someone else then pushed to, with their checks passed. */
const theirsPassed = [...readyOnTap(), checksFinished('b1', theirHead, [passedCheck])];
const movedTo = (branchMoved: string): Event =>
  baseChecked('b1', firstHead, baseTip, { branchMoved });

describe('what an open pull request waits for (#2263)', () => {
  it('says to merge one a base check found at the head whose checks passed', () => {
    assert.equal(detailOf([...theirsPassed, movedTo(theirHead)]), merge);
  });

  it('says no merge once a base check finds another head than the one whose checks passed', () => {
    assert.equal(detailOf([...theirsPassed, movedTo('b'.repeat(40))]), elsewhere);
  });

  it('says no merge once a round finds the branch moved', () => {
    const moved = pushed('b1', firstHead, 2, { moved: theirHead });
    assert.equal(detailOf([...readyOnTap(), moved]), elsewhere);
  });

  it('says to merge one whose latest push pushed nothing, which Foedrum follows no more', () => {
    const empty = pushed('b1', firstHead, 2, { empty: true });
    assert.equal(detailOf([...openedOnTap(), empty]), merge);
  });

  it('says to wait for the merge brief once the checks passed', () => {
    const green = [...openedOnTap(), checksFinished('b1', firstHead, [passedCheck])];
    assert.equal(
      detailOf(green),
      `no merge yet, a pull request waits for its merge brief: ${fixPullRequest}`,
    );
  });

  it('names one not ready apart from the one to merge', () => {
    const other = 'https://github.com/acme/web/pull/3';
    const both = eventBuilders['batch.on_tap']({
      batchId: 'b1',
      pullRequests: [fixPullRequest, other],
    });
    assert.equal(
      detailOf([...openedOnTap(), both]),
      `merge a pull request: ${other}; not ready to merge yet: ${fixPullRequest}`,
    );
  });

  it('reads the wait as with every recipe when the recipes cannot be read', () => {
    const unread = (): Recipes => assert.fail('no recipes');
    assert.equal(detailOf(readyOnTap(), unread), merge);
  });

  it('lists a draft a person holds as one, not as ready to merge', async () => {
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
      clock: () => new Date('2026-10-15T12:00:00.000Z'),
    });
    const [key] = effects.due(fold(heldDraft()), 'b1');
    assert.ok(key);
    await effects.target.apply(effectKey.encode(key));
    assert.doesNotMatch(body, /is ready to merge on/);
    assert.match(body, /is a draft a person holds, with a merge brief on `cccccccc`/);
  });
});
