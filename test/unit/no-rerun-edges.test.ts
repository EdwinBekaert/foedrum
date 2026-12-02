// The edges of a failing check no rerun reaches and of a remark a later round answered again (#1323,
// ADR 0508): how the stop that says so reads on the command line and in the status comment, the
// retry of it, which asks for no rerun either, and what a later findings round may change of a
// review's reply. The command log is the real one on a store in memory, and no test reaches GitHub
// (ADR 0021).

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { noCommitAnswersOf } from '../../src/brewers/attempt-plan.ts';
import { describeLane } from '../../src/cli/status.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { type Batch, fold } from '../../src/engine/fold.ts';
import { reviewAnswers } from '../../src/engine/review-remarks.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import type { Event, HeadCheck, StuckReason } from '../../src/schemas/events.ts';
import {
  answeredRound,
  checksRoute,
  doneWith,
  reviewRoute,
  reviewsRead,
} from '../helpers/answered-round.ts';
import { judgedLog, judgedNow, tickOf } from '../helpers/judged-checks-log.ts';
import { reviewThenFindingsRound } from '../helpers/later-findings-round.ts';
import {
  checksFinished,
  failedCheck,
  firstHead,
  fixPullRequest,
  OPEN,
  openedOnTap,
  secondHead,
} from '../helpers/open-pull-request.ts';

const status: HeadCheck = { name: 'ci / status', kind: 'status', conclusion: 'failure' };
const thirdHead = 'f'.repeat(40);

const batchOf = (events: readonly Event[]): Batch => {
  const found = fold(events).batches.get('b1');
  assert.ok(found, 'the events fold to no batch b1');
  return found;
};

describe('the stop of a failing check no rerun reaches (#1323, ADR 0508)', () => {
  const noRerun: StuckReason = {
    kind: 'pull_request_failed',
    stepId: OPEN,
    pullRequest: fixPullRequest,
    head: firstHead,
    rounds: 2,
    failed: [{ name: 'ci / status', conclusion: 'failure' }],
    more: 0,
    cause: { kind: 'no_rerun' },
  };
  const stuckBatch = (reason: StuckReason): Batch => ({
    id: 'b1',
    issue: 12,
    recipe: { name: 'nip', reason: 'label', source: 'label' },
    steps: new Map(),
    rewinds: [],
    lane: {
      kind: 'stuck',
      reason,
      options: ['retry', 'cancel'],
      remindAt: '2026-10-17T12:00:00.000Z',
    },
  });

  it('says on the command line that a failed check has no Actions run to run again, not that the rounds were used up', () => {
    const { detail } = describeLane(stuckBatch(noRerun), '12');
    assert.ok(
      detail.startsWith(
        `${fixPullRequest} failed its checks on ${firstHead} at ${OPEN} after 2 rounds, and a failed check has no Actions run to run again`,
      ),
      detail,
    );
  });

  const waiting = (reason: StuckReason): string => {
    const text = renderStatus(stuckBatch(reason), ['plan', OPEN]);
    return text.split('\n').find((line) => line.includes('**Waiting for you**')) ?? '';
  };

  it('says in the status comment that it has no Actions run to run again, with the failed check', () => {
    const line = waiting(noRerun);
    assert.match(line, /failed its checks on `c{40}` after 2 rounds/);
    assert.match(line, /a failed check has no Actions run to run again: ci \/ status \(failure\)$/);
    assert.doesNotMatch(line, /failed again/);
  });

  it('says in the status comment that the checks failed again when they ran again: regression test', () => {
    const line = waiting({ ...noRerun, cause: { kind: 'rerun' } });
    assert.match(line, /failed again on `c{40}` when its checks ran again after 2 rounds/);
    assert.doesNotMatch(line, /no Actions run/);
  });

  describe('and its retry', () => {
    let store: EventStore | undefined;
    afterEach(() => store?.close());

    it('goes back along the route with no cause, and offers no not-this-changes, since the commit status stays', () => {
      const opened = judgedLog([
        ...openedOnTap(),
        checksFinished('b1', firstHead, [failedCheck, status]),
        ...answeredRound(checksRoute(), doneWith([])),
      ]);
      store = opened.store;
      const { log } = opened;
      const [command] = tickOf(log);
      assert.equal(command?.kind, 'fix_pull_request');
      const stopped = log.issue(command as never, judgedNow);
      assert.equal(stopped.kind, 'accepted', JSON.stringify(stopped));
      const stuck = stopped.kind === 'accepted' ? stopped.events.at(-1) : undefined;
      assert.ok(
        stuck?.type === 'batch.stuck' &&
          stuck.reason.kind === 'pull_request_failed' &&
          stuck.reason.cause?.kind === 'no_rerun',
        JSON.stringify(stuck),
      );
      const retry = log.issue(
        { kind: 'retry', batchId: 'b1', by: 'ann', via: 'terminal' },
        judgedNow,
      );
      assert.equal(retry.kind, 'accepted', JSON.stringify(retry));
      const scheduled = retry.kind === 'accepted' ? retry.events.at(-1) : undefined;
      assert.ok(scheduled?.type === 'step.scheduled', JSON.stringify(scheduled));
      assert.deepStrictEqual(scheduled.route, {
        from: OPEN,
        why: 'pull_request',
        pullRequest: fixPullRequest,
        head: firstHead,
      });
      const batch = log.state().batches.get('b1');
      assert.ok(batch);
      assert.deepStrictEqual(
        noCommitAnswersOf(batch, { batchId: 'b1', stepId: 'plan', attempt: scheduled.attempt }),
        [],
      );
    });
  });
});

describe('the answers of a failing-check round whose record is of another head (#1323, ADR 0508)', () => {
  it('names not-this-changes alone, since no failed check of this head is known to lack a run', () => {
    const batch = batchOf([
      ...openedOnTap(),
      checksFinished('b1', firstHead, [failedCheck, status]),
      ...answeredRound(checksRoute(secondHead), doneWith([])),
    ]);
    assert.deepStrictEqual(
      noCommitAnswersOf(batch, { batchId: 'b1', stepId: 'plan', attempt: 2 }),
      ['not-this-changes'],
    );
  });
});

describe('the last disposition of a remark, at its edges (#1323, ADR 0508)', () => {
  const dismissed = { file: 'src/old.ts', disposition: 'dismissed', why: 'the demo entry point' };
  const dispositionOf = (batch: Batch, file: string | undefined): string | undefined =>
    reviewAnswers(batch)[0]?.remarks.find(({ remark }) => remark.file === file)?.disposition
      ?.disposition;

  it('keeps the disposition of the review’s body when a later findings round gave a finding about the change as a whole', () => {
    const batch = batchOf(
      reviewThenFindingsRound(
        [{ disposition: 'pre-existing', why: 'it was there before the change' }, dismissed],
        [{ disposition: 'fixed' }, { file: 'src/old.ts', disposition: 'fixed' }],
      ),
    );
    assert.equal(dispositionOf(batch, undefined), 'pre-existing');
    assert.equal(dispositionOf(batch, 'src/old.ts'), 'fixed');
  });

  it('keeps the dismissal when the later findings round did not succeed', () => {
    const events = reviewThenFindingsRound(
      [dismissed],
      [{ file: 'src/old.ts', disposition: 'fixed' }],
    );
    const failedLater = events.map(
      (event): Event =>
        event.type === 'step.finished' && event.stepId === 'plan' && event.attempt === 3
          ? { ...event, outcome: { kind: 'failed', retryable: false, reason: 'no way through' } }
          : event,
    );
    assert.equal(dispositionOf(batchOf(failedLater), 'src/old.ts'), 'dismissed');
  });

  it('keeps the dismissal when the findings round that fixed it belongs to a later round sent back from the pull request', () => {
    const batch = batchOf([
      ...openedOnTap(),
      reviewsRead(),
      ...answeredRound(reviewRoute([81]), doneWith([dismissed])),
      ...answeredRound(checksRoute(secondHead), doneWith([]), secondHead, 3),
      ...answeredRound(
        { from: 'taste', why: 'findings' },
        doneWith([{ file: 'src/old.ts', disposition: 'fixed' }]),
        thirdHead,
        4,
      ),
    ]);
    assert.equal(dispositionOf(batch, 'src/old.ts'), 'dismissed');
  });
});
