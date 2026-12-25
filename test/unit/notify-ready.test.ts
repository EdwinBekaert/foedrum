// When a pull request is told as ready to merge, and what a command that cannot run leaves behind.
// Folded events and a fake runner; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sendExample, waitingIn } from '../../src/cli/notify.ts';
import { fold } from '../../src/engine/fold.ts';
import type { ExecResult } from '../../src/platform/processes.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { notifying, ran, recordingRunner, waiting } from '../helpers/notify.ts';
import {
  baseChecked,
  baseTip,
  briefed,
  checksFinished,
  checksPending,
  failedCheck,
  firstHead,
  fixPullRequest,
  heldDraft,
  openedOnTap,
  passedCheck,
  readyOnTap,
  theirHead,
} from '../helpers/open-pull-request.ts';

const where = { brewery: 'acme/brewery', hostname: 'github.com' };
const told = (events: readonly Event[]): string[] =>
  waitingIn(fold(events), where).map(({ url }) => url);

describe('a pull request that is told as ready to merge (#1062)', () => {
  const green = [...openedOnTap(), checksFinished('b1', firstHead, [passedCheck])];

  it('waits for the merge brief of a pull request Foedrum follows', () => {
    assert.deepStrictEqual(told(openedOnTap()), []);
    assert.deepStrictEqual(told([...openedOnTap(), checksPending('b1', firstHead)]), []);
    assert.deepStrictEqual(told(green), []);
    assert.deepStrictEqual(told(briefed(green)), [fixPullRequest]);
  });

  it('waits again once the checks of the briefed head fail', () => {
    const failed = checksFinished('b1', firstHead, [failedCheck]);
    assert.deepStrictEqual(told([...briefed(green), failed]), []);
  });

  it('tells of one whose head no push of the batch made, which gets no brief', () => {
    const theirs = checksFinished('b1', theirHead, [passedCheck]);
    assert.deepStrictEqual(told([...readyOnTap(), theirs]), [fixPullRequest]);
  });

  it('does not tell of one someone else pushed to while the checks of their head run', () => {
    assert.deepStrictEqual(told([...readyOnTap(), checksPending('b1', theirHead)]), []);
  });

  it('does not tell of one someone else pushed to whose head fails its checks', () => {
    const theirs = checksFinished('b1', theirHead, [failedCheck]);
    assert.deepStrictEqual(told([...readyOnTap(), theirs]), []);
  });

  it('does not tell of one a base check found pushed to before the checks of that head are read', () => {
    const moved = baseChecked('b1', firstHead, baseTip, { branchMoved: theirHead });
    assert.deepStrictEqual(told([...readyOnTap(), moved]), []);
  });

  it('does not tell of one a person made a draft, although its brief is current', () => {
    assert.deepStrictEqual(told(heldDraft()), []);
  });

  it('tells of one a review asks a fix of, which its recipe has no way back to brew', () => {
    const review = eventBuilders['pull_request.reviews_read']({
      batchId: 'b1',
      pullRequest: fixPullRequest,
      reviews: [{ id: 81, by: 'ann', body: 'Name the flag.', comments: [] }],
    });
    const recipes = fakeRecipes({ ale: fakeRecipe({ steps: ['plan'], pullRequests: [] }) });
    const state = fold([...readyOnTap(), review]);
    assert.deepStrictEqual(
      waitingIn(state, { ...where, recipes }).map(({ url }) => url),
      [fixPullRequest],
    );
  });

  it('tells at once of one it does not follow, which gets no brief', () => {
    const other = 'https://github.com/acme/web/pull/3';
    const both = eventBuilders['batch.on_tap']({
      batchId: 'b1',
      pullRequests: [fixPullRequest, other],
    });
    assert.deepStrictEqual(told([...openedOnTap(), both]), [other]);
  });
});

describe('the notify command that cannot run (#1062)', () => {
  const failureOf = async (end: ExecResult): Promise<string> => {
    const { exec } = recordingRunner(async () => end);
    const where = { cwd: '/work/brewery', platform: 'linux', exec } as const;
    return (await sendExample('{ "notify": "send" }', where)).stderr;
  };

  it('starts in a Job Object, so a kill on Windows takes what it started', async () => {
    const { runs, exec } = recordingRunner();
    await sendExample('{ "notify": "send" }', { cwd: '/work/brewery', platform: 'win32', exec });
    assert.equal(runs[0]?.options.jobObject, true);
  });

  it('names the signal that ended it', async () => {
    assert.match(await failureOf(ran(null, { signal: 'SIGSEGV' })), /ended by SIGSEGV$/m);
  });

  it('says why it did not start, on one line, without the command: regression test', async () => {
    // The runner's reason starts with the command line, whose address may be secret.
    const stderr = 'send: cannot run in a Job Object:\nno .NET\n';
    assert.match(
      await failureOf(ran(null, { stderr })),
      /did not start: cannot run in a Job Object: no \.NET$/m,
    );
  });
});

describe('the last message of a serve that ends (#1062)', () => {
  it('goes before its minute is over', () => {
    const t = notifying();
    t.notifier.add(waiting(1));
    assert.equal(t.notifier.pass(undefined, true).length, 1);
    assert.equal(t.sent.length, 1);
  });

  it('stays held in quiet hours', () => {
    const t = notifying({ quietHours: { from: '11:00', to: '13:00' } });
    t.notifier.add(waiting(1));
    assert.deepStrictEqual(t.notifier.pass(undefined, true), []);
    assert.deepStrictEqual(t.sent, []);
  });
});
