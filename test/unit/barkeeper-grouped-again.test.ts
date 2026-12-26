// An issue command run again over what an earlier one did: a second ticket takes its originals over,
// and a run that stopped before its record is finished, not taken for done. Through runCli with a
// fake GitHub: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { breweryCloseEffects } from '../../src/engine/brewery-closes.ts';
import { fold } from '../../src/engine/fold.ts';
import { eventsOf } from '../helpers/barkeeper.ts';
import {
  BREWERY,
  brewed,
  githubWith,
  type IssueDesk,
  issueDesk,
  LOGIN,
  refused,
  storeWithRights,
  succeeds,
  typed,
  WEB,
} from '../helpers/barkeeper-issues.ts';
import type { FakeGitHub } from '../helpers/fake-github.ts';

const group = ['group', 'One ticket', '3', '5'];

/** A desk that adds the label of `number` and then fails, as when GitHub's answer times out. */
const diesAfterLabelling = (github: FakeGitHub, number: number) => (): IssueDesk => {
  const desk = issueDesk(github);
  return {
    ...desk,
    addLabel: async (repo, issue, label) => {
      await desk.addLabel(repo, issue, label);
      if (issue === number) throw new Error('GitHub did not answer in time');
    },
  };
};

const free = (github: FakeGitHub, ...numbers: readonly number[]): void => {
  for (const number of numbers) github.issue(BREWERY, number).labels.length = 0;
};

/** The number of the latest issue opened in `repo`. */
const latestOpened = (github: FakeGitHub, repo = BREWERY): number =>
  github.opened(repo).at(-1)?.number ?? assert.fail(`no issue was opened in ${repo}`);

describe('a second ticket of freed originals', () => {
  it('is found again and recorded when its run stopped before the record', async () => {
    const github = githubWith(BREWERY, [3, 5]);
    const store = storeWithRights(['group']);
    succeeds(await typed(store, github, group));
    free(github, 3, 5);
    const died = await typed(store, github, group, {
      issueMarks: diesAfterLabelling(github, 5),
    });
    assert.notEqual(died.exitCode, 0, died.stdout);
    const second = latestOpened(github);

    const again = await typed(store, github, group);

    succeeds(again);
    assert.match(again.stdout, new RegExp(`#${second} takes over #3, #5`));
    assert.equal(github.opened(BREWERY).length, 2);
    const after = await typed(store, github, group);
    assert.match(after.stdout, new RegExp(`are in #${second} already`));
  });

  it('alone closes the originals it took over, those of its own repository', async () => {
    const github = githubWith(BREWERY, [3, 5, 9]);
    for (const number of [3, 5]) {
      Object.assign(github.issue(WEB, number), { title: `Report ${number}`, body: 'x' });
    }
    const store = storeWithRights(['group']);
    succeeds(await typed(store, github, group));
    const first = latestOpened(github);
    free(github, 3);
    succeeds(await typed(store, github, ['group', 'Another ticket', '3', '9']));
    const second = latestOpened(github);
    // The same numbers in another repository are other issues.
    succeeds(await typed(store, github, ['group', 'One ticket', 'web#3', 'web#5']));
    brewed(store, `${first}-1`, { issue: first }, 'merged');
    brewed(store, `${second}-1`, { issue: second }, 'merged', {
      pullRequest: 'https://github.com/acme/web/pull/32',
    });

    const state = fold(eventsOf(store));
    const closes = breweryCloseEffects({
      marks: issueDesk(github),
      brewery: BREWERY,
      login: LOGIN,
    });
    const originals = (ticket: number): string[] =>
      closes
        .due(state, `${ticket}-1`)
        .flatMap((key) => ('effect' in key ? [key.effect] : []))
        .filter((effect) => /^original\.\d+\.issue$/.test(effect));

    assert.deepEqual(originals(first), ['original.5.issue']);
    assert.deepEqual(originals(second), ['original.3.issue', 'original.9.issue']);
  });

  it('is not said to be in the first ticket once another took one of them over', async () => {
    const github = githubWith(BREWERY, [3, 5, 9]);
    const store = storeWithRights(['group']);
    succeeds(await typed(store, github, group));
    free(github, 3);
    succeeds(await typed(store, github, ['group', 'Another ticket', '3', '9']));

    refused(await typed(store, github, group), /#3 is labelled .*another ticket holds it/);

    assert.equal(github.opened(BREWERY).length, 2);
  });
});

describe('a label given again', () => {
  it('is recorded when its run stopped after the labels and before the record', async () => {
    const github = githubWith(BREWERY, [3]);
    const store = storeWithRights(['label']);
    const label = ['label', '3', 'bug'];
    const decided = () => eventsOf(store).filter(({ type }) => type === 'barkeeper.decided').length;
    succeeds(await typed(store, github, label));
    free(github, 3);
    const died = await typed(store, github, label, {
      issueMarks: diesAfterLabelling(github, 3),
    });
    assert.notEqual(died.exitCode, 0, died.stdout);
    assert.equal(decided(), 1);

    succeeds(await typed(store, github, label));

    assert.equal(decided(), 2);
    // One reason for each time the label was given.
    assert.equal(github.issue(BREWERY, 3).comments.length, 2);
  });
});
