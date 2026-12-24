// When a pull request is told as ready to merge, and what a command that cannot run leaves behind.
// Folded events and a fake runner; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sendExample, waitingIn } from '../../src/cli/notify.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { briefKey, readyOf } from '../../src/engine/merge-brief.ts';
import type { ExecResult } from '../../src/platform/processes.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { notifying, ran, recordingRunner, waiting } from '../helpers/notify.ts';
import {
  checksFinished,
  checksPending,
  failedCheck,
  firstHead,
  fixPullRequest,
  openedOnTap,
  passedCheck,
} from '../helpers/open-pull-request.ts';

const where = { brewery: 'acme/brewery', hostname: 'github.com' };
const told = (events: readonly Event[]): string[] =>
  waitingIn(fold(events), where).map(({ url }) => url);

/** `events`, then the merge brief of the record that makes the pull request ready. */
const briefed = (events: readonly Event[]): Event[] => {
  const state = fold(events);
  const batch = state.batches.get('b1') ?? assert.fail('no batch b1');
  const ready = readyOf(state, batch) ?? assert.fail('the pull request is not ready');
  const { pullRequest, head, digest } = ready;
  const posted = eventBuilders['effect.applied']({
    key: effectKey.encode(briefKey('b1', 1)),
    result: { comment: 5, pullRequest, head, digest },
  });
  return [...events, posted];
};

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
    const theirs = checksPending('b1', 'a'.repeat(40));
    assert.deepStrictEqual(told([...openedOnTap(), theirs]), [fixPullRequest]);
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
