// What an open pull request waits for, at the edges: a head someone else moved on from, a push that
// left the pull request as it was, one not ready beside another, and a draft a person holds in the
// status comment's list. Folded events; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { statusRow } from '../../src/cli/status.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { briefKey } from '../../src/engine/merge-brief.ts';
import type { Recipes } from '../../src/engine/recipes.ts';
import { statusEffects } from '../../src/engine/status-comment.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import {
  baseChecked,
  baseTip,
  briefMarked,
  checksFinished,
  checksPending,
  failedCheck,
  firstHead,
  fixPullRequest,
  heldDraft,
  openedDraftlessOnTap,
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

const draft = `mark a draft pull request ready: ${fixPullRequest}`;
const greenWait = `no merge yet, a pull request waits for green checks: ${fixPullRequest}`;
const emptyPush = pushed('b1', firstHead, 2, { empty: true });
/** `readyOnTap`, whose checks then run again, so that Foedrum turns it back as `result` says. */
const turnedBack = (result: Record<string, true>): Event[] => [
  ...readyOnTap(),
  checksPending('b1', firstHead),
  briefMarked('draft', result),
  checksFinished('b1', theirHead, [passedCheck]),
];

/** The status comment posted after `events`. */
const commentOf = async (events: readonly Event[]): Promise<string> => {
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
  const [key] = effects.due(fold(events), 'b1');
  assert.ok(key);
  await effects.target.apply(effectKey.encode(key));
  return body;
};

describe('what an open pull request waits for (#2263)', () => {
  it('says no merge once a base check finds the push, whose later head no check is read on', () => {
    assert.equal(detailOf([...theirsPassed, movedTo(theirHead)]), elsewhere);
    assert.equal(detailOf([...theirsPassed, movedTo('b'.repeat(40))]), elsewhere);
  });

  it('says to mark ready a draft someone else fixed, which no brief ever marked', () => {
    const fixed = [...openedOnTap(), checksFinished('b1', theirHead, [passedCheck])];
    assert.equal(detailOf(fixed), draft);
  });

  it('says to mark ready one Foedrum turned back, which someone else then fixed', () => {
    assert.equal(detailOf(turnedBack({ draft: true })), draft);
  });

  it('says to merge one a repository without drafts kept ready, which someone else fixed', () => {
    assert.equal(detailOf(turnedBack({ draftless: true })), merge);
  });

  it('says no merge once a round finds the branch moved', () => {
    const moved = pushed('b1', firstHead, 2, { moved: theirHead });
    assert.equal(detailOf([...readyOnTap(), moved]), elsewhere);
  });

  it('keeps one marked ready as ready while a later brief has no mark yet', () => {
    const later = eventBuilders['effect.applied']({
      key: effectKey.encode(briefKey('b1', 2)),
      result: { comment: 6, pullRequest: fixPullRequest, head: firstHead, digest: 'f'.repeat(16) },
    });
    const fixed = checksFinished('b1', theirHead, [passedCheck]);
    assert.equal(detailOf([...readyOnTap(), later, fixed]), merge);
  });

  it('says to merge one marked ready whose latest push pushed nothing, followed no more', () => {
    assert.equal(detailOf([...readyOnTap(), emptyPush]), merge);
  });

  it('says to mark ready a draft whose latest push pushed nothing', () => {
    assert.equal(detailOf([...openedOnTap(), emptyPush]), draft);
  });

  it('says no merge of one followed no more whose checks read last did not pass', () => {
    const failed = checksFinished('b1', firstHead, [failedCheck]);
    assert.equal(detailOf([...readyOnTap(), failed, emptyPush]), greenWait);
    assert.equal(detailOf([...readyOnTap(), checksPending('b1', firstHead), emptyPush]), greenWait);
  });

  it('says no merge on a pass of their head once Foedrum follows the branch no more', () => {
    assert.equal(detailOf([...theirsPassed, emptyPush]), elsewhere);
  });

  it('names the failed checks of a draft a person holds, not the mark to ready', () => {
    const failed = checksFinished('b1', firstHead, [failedCheck]);
    assert.equal(detailOf([...heldDraft(), failed]), greenWait);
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
    const body = await commentOf(heldDraft());
    assert.doesNotMatch(body, /is ready to merge on/);
    assert.match(body, /is a draft a person holds, with a merge brief on `cccccccc`/);
  });

  it('says on the Next line to mark a draft ready that someone else fixed', async () => {
    const body = await commentOf([
      ...openedOnTap(),
      checksFinished('b1', theirHead, [passedCheck]),
    ]);
    assert.match(body, /^Next: mark <[^>]+> ready yourself, then merge it: it is a draft\.$/m);
  });

  it('says on the Next line too to look at one pushed to, not to merge it', async () => {
    const body = await commentOf([...theirsPassed, movedTo(theirHead)]);
    assert.match(
      body,
      /^Next: Foedrum follows <[^>]+> no more: look at a pull request someone else pushed to\.$/m,
    );
  });
});

describe('the Next line of a pull request the log knows is ready, followed no more', () => {
  const nextOf = async (events: readonly Event[]): Promise<string> =>
    (await commentOf(events)).split('\n').find((line) => line.startsWith('Next:')) ?? '';

  const readyAs = async (events: readonly Event[]): Promise<void> => {
    const next = await nextOf(events);
    assert.match(next, /review and merge it without a merge brief/);
    assert.doesNotMatch(next, /mark .*ready/);
  };

  it('says to review and merge one Foedrum marked ready, and not to mark it ready', () =>
    readyAs([...readyOnTap(), emptyPush]));

  it('says the same of one opened ready, in a repository without drafts', () =>
    readyAs([...openedDraftlessOnTap(), emptyPush]));

  it('keeps the words for a pull request the ledger did not open, beside one it knows is ready', async () => {
    const other = 'https://github.com/acme/web/pull/3';
    const both = eventBuilders['batch.on_tap']({
      batchId: 'b1',
      pullRequests: [fixPullRequest, other],
    });
    const next = await nextOf([...readyOnTap(), emptyPush, both]);
    assert.ok(
      next.includes(
        `<${other}> no more: review and merge it without a merge brief, or mark it ready yourself`,
      ),
      next,
    );
  });
});
