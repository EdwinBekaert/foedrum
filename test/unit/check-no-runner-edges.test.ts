// The edges of a failing check that never ran the tests: what keeps it from the
// rerun without a round, what the rerun records, and how the stop of a check that never ran twice
// reads on the command line and in the status comment. The command log is the real one on a store
// in memory, and no test reaches GitHub.

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { describeLane } from '../../src/cli/status.ts';
import type { CommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import type { Event, HeadCheck } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { judgedLog, judgedNow, recorded, tickOf } from '../helpers/judged-checks-log.ts';
import {
  checksFinished,
  checksPending,
  failedCheck,
  firstHead,
  fixPullRequest,
  fixRound,
  OPEN,
  openedOnTap,
  passedCheck,
  secondHead,
} from '../helpers/open-pull-request.ts';

const cancelled: HeadCheck = { ...failedCheck, conclusion: 'cancelled' };

describe('a failing check that never ran the tests, at its edges (#1373, ADR 0530)', () => {
  const stores: EventStore[] = [];
  afterEach(() => {
    for (const store of stores.splice(0)) store.close();
  });

  const logOf = (events: readonly Event[]): CommandLog => {
    const opened = judgedLog(events);
    stores.push(opened.store);
    return opened.log;
  };
  const issued = (log: CommandLog): readonly Event[] => {
    const [command] = tickOf(log);
    assert.ok(command, 'no command to issue');
    const decision = log.issue(command, judgedNow);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    return decision.kind === 'accepted' ? decision.events : [];
  };
  const rerunOf = (head: string) => ({
    kind: 'rerun_checks',
    batchId: 'b1',
    pullRequest: fixPullRequest,
    head,
  });

  it('names the check that never ran in the event of its rerun', () => {
    const log = logOf([
      ...openedOnTap(),
      checksFinished('b1', firstHead, [cancelled, passedCheck]),
    ]);
    const rerun = issued(log).find((event) => event.type === 'pull_request.checks_rerun');
    assert.deepStrictEqual(
      rerun,
      eventBuilders['pull_request.checks_rerun']({
        batchId: 'b1',
        pullRequest: fixPullRequest,
        head: firstHead,
        never: ['ci / test'],
      }),
    );
  });

  it('counts a round for a cancelled job with no Actions run to run again', () => {
    const external: HeadCheck = {
      name: 'ci / external',
      kind: 'check_run',
      conclusion: 'cancelled',
    };
    const log = logOf([...openedOnTap(), checksFinished('b1', firstHead, [external, passedCheck])]);
    assert.deepStrictEqual(tickOf(log), [
      {
        kind: 'fix_pull_request',
        batchId: 'b1',
        pullRequest: fixPullRequest,
        head: firstHead,
        cause: { kind: 'checks' },
      },
    ]);
  });

  it('counts a round when a test job fails on the rerun of a job that never ran, and does not stop the batch', () => {
    const log = logOf([
      ...openedOnTap(),
      checksFinished('b1', firstHead, [cancelled, passedCheck]),
    ]);
    issued(log);
    recorded(log, checksPending('b1', firstHead));
    recorded(log, checksFinished('b1', firstHead, [failedCheck, passedCheck]));
    const events = issued(log);
    assert.ok(events.some((event) => event.type === 'step.scheduled'));
    assert.ok(!events.some((event) => event.type === 'batch.stuck'));
    assert.equal(log.state().batches.get('b1')?.lane.kind, 'brewing');
  });

  it('runs a job that never ran again on a later head, though it never ran on the first', () => {
    const log = logOf([
      ...openedOnTap(),
      checksFinished('b1', firstHead, [cancelled, passedCheck]),
      eventBuilders['pull_request.checks_rerun']({
        batchId: 'b1',
        pullRequest: fixPullRequest,
        head: firstHead,
        never: ['ci / test'],
      }),
      checksPending('b1', firstHead),
      ...fixRound('b1', firstHead, secondHead),
      checksFinished('b1', secondHead, [cancelled, passedCheck]),
    ]);
    assert.deepStrictEqual(tickOf(log), [rerunOf(secondHead)]);
  });

  describe('and the batch stopped because the same job never ran twice', () => {
    const stoppedLog = (): CommandLog => {
      const log = logOf([
        ...openedOnTap(),
        checksFinished('b1', firstHead, [cancelled, passedCheck]),
      ]);
      issued(log);
      recorded(log, checksPending('b1', firstHead));
      recorded(log, checksFinished('b1', firstHead, [cancelled, passedCheck]));
      issued(log);
      return log;
    };

    it('says on the command line that the tests never ran, not that they failed', () => {
      const batch = stoppedLog().state().batches.get('b1');
      assert.ok(batch);
      const { detail } = describeLane(batch, '12');
      assert.ok(
        detail.startsWith(
          `${fixPullRequest} never ran the tests of its checks on ${firstHead}, not even when they ran again at ${OPEN} after 0 rounds`,
        ),
        detail,
      );
    });

    it('says in the status comment that the tests never ran, with the check that did not', () => {
      const batch = stoppedLog().state().batches.get('b1');
      assert.ok(batch);
      const line =
        renderStatus(batch, ['plan', OPEN])
          .split('\n')
          .find((text) => text.includes('**Waiting for you**')) ?? '';
      assert.match(
        line,
        /never ran the tests of its checks on `c{40}`, not even when they ran again/,
      );
      assert.match(line, /ci \/ test \(cancelled\)/);
      assert.doesNotMatch(line, /failed its checks/);
    });
  });
});
