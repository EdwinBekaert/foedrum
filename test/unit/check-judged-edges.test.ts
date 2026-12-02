// The edges of a failing check judged not this change's (#1177, ADR 0432): each condition that
// makes the engine run the failed check again instead of sending the batch back has a case only it
// rejects, and a rerun that ended between two passes still stops the batch when it failed again.
// The command log is the real one on a store in memory, and no test reaches GitHub (ADR 0021).

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { EventStore } from '../../src/engine/event-store.ts';
import type { Event, HeadCheck } from '../../src/schemas/events.ts';
import {
  answeredRound,
  checksRoute,
  doneWith,
  reviewRoute,
  reviewsRead,
} from '../helpers/answered-round.ts';
import { judgedLog, judgedNow, recorded, tickOf } from '../helpers/judged-checks-log.ts';
import {
  checksFinished,
  failedCheck,
  firstHead,
  fixPullRequest,
  openedOnTap,
  passedCheck,
  secondHead,
} from '../helpers/open-pull-request.ts';

const notOurs = doneWith([{ disposition: 'not-this-changes', why: 'a runner limit' }]);
const dismissed = doneWith([{ disposition: 'dismissed', why: 'src/a.ts is not the change’s' }]);
const rerun = {
  kind: 'rerun_checks',
  batchId: 'b1',
  pullRequest: fixPullRequest,
  head: firstHead,
};

describe('what makes a failing check go back for another round instead of a rerun (#1177, ADR 0432)', () => {
  let store: EventStore | undefined;
  afterEach(() => store?.close());

  const kindsAfter = (events: readonly Event[]): string[] => {
    const opened = judgedLog(events);
    store = opened.store;
    return tickOf(opened.log).map(({ kind }) => kind);
  };
  const failedWith = (...checks: HeadCheck[]) => checksFinished('b1', firstHead, checks);

  it('reruns the check of a round judged not this change’s, as the control of the cases below', () => {
    const kinds = kindsAfter([
      ...openedOnTap(),
      failedWith(failedCheck, passedCheck),
      ...answeredRound(checksRoute(), notOurs),
    ]);
    assert.deepStrictEqual(kinds, ['rerun_checks']);
  });

  it('sends the batch back when the round dismissed the failure instead of judging it not this change’s', () => {
    const kinds = kindsAfter([
      ...openedOnTap(),
      failedWith(failedCheck, passedCheck),
      ...answeredRound(checksRoute(), dismissed),
    ]);
    assert.deepStrictEqual(kinds, ['fix_pull_request']);
  });

  it('sends the batch back when the judging round was a review’s, not the failing checks’', () => {
    const kinds = kindsAfter([
      ...openedOnTap(),
      reviewsRead(),
      failedWith(failedCheck, passedCheck),
      ...answeredRound(reviewRoute([81]), notOurs),
    ]);
    assert.deepStrictEqual(kinds, ['fix_pull_request']);
  });

  it('sends the batch back when the judging round went back for another head', () => {
    const kinds = kindsAfter([
      ...openedOnTap(),
      failedWith(failedCheck, passedCheck),
      ...answeredRound(checksRoute(secondHead), notOurs),
    ]);
    assert.deepStrictEqual(kinds, ['fix_pull_request']);
  });

  it('sends the batch back when the judging round did not succeed', () => {
    const events = answeredRound(checksRoute(), notOurs).map(
      (event): Event =>
        event.type === 'step.finished' && event.stepId === 'plan'
          ? { ...event, outcome: { kind: 'failed', retryable: false, reason: 'no way through' } }
          : event,
    );
    const kinds = kindsAfter([...openedOnTap(), failedWith(failedCheck, passedCheck), ...events]);
    assert.deepStrictEqual(kinds, ['fix_pull_request']);
  });

  it('sends the batch back when a failed check is no Actions job, so only the job would run again', () => {
    const status: HeadCheck = { name: 'ci / status', kind: 'status', conclusion: 'failure' };
    const kinds = kindsAfter([
      ...openedOnTap(),
      failedWith(failedCheck, status),
      ...answeredRound(checksRoute(), notOurs),
    ]);
    assert.deepStrictEqual(kinds, ['fix_pull_request']);
  });

  it('sends the batch back when no failed check has a run to run again', () => {
    const elsewhere = { ...failedCheck, url: 'https://ci.example.com/build/7' };
    const kinds = kindsAfter([
      ...openedOnTap(),
      failedWith(elsewhere, passedCheck),
      ...answeredRound(checksRoute(), notOurs),
    ]);
    assert.deepStrictEqual(kinds, ['fix_pull_request']);
  });

  it('reruns the check when the judging attempt was the retry of a failed one, which carries no route', () => {
    const lost: Event[] = [
      {
        type: 'step.scheduled',
        batchId: 'b1',
        stepId: 'plan',
        attempt: 2,
        deadlineAt: '2026-10-15T13:00:00.000Z',
        route: checksRoute(),
      },
      {
        type: 'step.started',
        at: '2026-10-15T12:00:00.000Z',
        batchId: 'b1',
        stepId: 'plan',
        attempt: 2,
      },
      {
        type: 'step.finished',
        at: '2026-10-15T12:00:00.000Z',
        batchId: 'b1',
        stepId: 'plan',
        attempt: 2,
        outcome: { kind: 'failed', retryable: true, reason: 'the brewer was lost' },
      },
    ];
    const retry = answeredRound(checksRoute(), notOurs, firstHead, 3).map(
      (event): Event =>
        event.type === 'step.scheduled' && event.stepId === 'plan'
          ? {
              type: 'step.scheduled',
              batchId: 'b1',
              stepId: 'plan',
              attempt: 3,
              deadlineAt: event.deadlineAt,
              retry: true,
            }
          : event,
    );
    const kinds = kindsAfter([
      ...openedOnTap(),
      failedWith(failedCheck, passedCheck),
      ...lost,
      ...retry,
    ]);
    assert.deepStrictEqual(kinds, ['rerun_checks']);
  });
});

describe('a rerun that ended between two passes (#1177, ADR 0432)', () => {
  let store: EventStore | undefined;
  afterEach(() => store?.close());

  it('stops the batch when the checks fail again, though no pass saw them running', () => {
    const opened = judgedLog([
      ...openedOnTap(),
      checksFinished('b1', firstHead),
      ...answeredRound(checksRoute(), notOurs),
    ]);
    store = opened.store;
    const { log } = opened;
    assert.deepStrictEqual(tickOf(log), [rerun]);
    assert.equal(log.issue(rerun as never, judgedNow).kind, 'accepted');
    // The rerun ran and ended before the next pass: a new job link, no record of it running.
    const again = { ...failedCheck, url: 'https://github.com/acme/api/actions/runs/7/job/8' };
    recorded(log, checksFinished('b1', firstHead, [again, passedCheck]));
    const [stop] = tickOf(log);
    assert.equal(stop?.kind, 'fix_pull_request');
    const decision = log.issue(stop as never, judgedNow);
    assert.equal(decision.kind, 'accepted');
    const stuck = decision.kind === 'accepted' ? decision.events.at(-1) : undefined;
    assert.equal(stuck?.type, 'batch.stuck');
  });
});
