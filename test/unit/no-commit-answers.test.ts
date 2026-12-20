// What answers a finding of a findings route with no commit: a failing check is
// answered by `not-this-changes` alone, since only that leads to a rerun; a Taster's finding and a
// review's remark by `dismissed` or `pre-existing`, which a rerun does not reach.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { noCommitAnswersOf } from '../../src/brewers/attempt-routes.ts';
import {
  type AttemptFacts,
  type AttemptLimits,
  settleAttempt,
} from '../../src/engine/brewer-runner.ts';
import { type Batch, fold } from '../../src/engine/fold.ts';
import type { Event, HeadCheck } from '../../src/schemas/events.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import {
  answeredRound,
  checksRoute,
  doneWith,
  reviewRoundEvents,
} from '../helpers/answered-round.ts';
import { outDoc } from '../helpers/fake-brewer-runner.ts';
import {
  baseChecked,
  baseTip,
  checksFinished,
  failedCheck,
  firstHead,
  fixPullRequest,
  OPEN,
  openedOnTap,
  passedCheck,
} from '../helpers/open-pull-request.ts';

const round = { batchId: 'b1', stepId: 'plan', attempt: 2 };

const batchOf = (events: readonly Event[]): Batch => {
  const found = fold(events).batches.get('b1');
  assert.ok(found, 'the events fold to no batch b1');
  return found;
};

describe('noCommitAnswersOf', () => {
  it('names not-this-changes alone for a round sent back for its failing checks', () => {
    const batch = batchOf([
      ...openedOnTap(),
      checksFinished('b1', firstHead),
      ...answeredRound(checksRoute(), doneWith([])),
    ]);
    assert.deepStrictEqual(noCommitAnswersOf(batch, round), ['not-this-changes']);
  });

  const status: HeadCheck = { name: 'ci / status', kind: 'status', conclusion: 'failure' };
  const elsewhere: HeadCheck = { ...failedCheck, url: 'https://ci.example.com/build/7' };
  const checksRound = (checks: readonly HeadCheck[]): Batch =>
    batchOf([
      ...openedOnTap(),
      checksFinished('b1', firstHead, checks),
      ...answeredRound(checksRoute(), doneWith([])),
    ]);

  it('names not-this-changes alone when a check that passed has no Actions run, as only a failed one needs a rerun: regression test', () => {
    assert.deepStrictEqual(
      noCommitAnswersOf(checksRound([failedCheck, { ...status, conclusion: 'success' }]), round),
      ['not-this-changes'],
    );
  });

  it('names no answer for a round whose failed checks include a commit status, which no rerun reaches (#1323)', () => {
    assert.deepStrictEqual(noCommitAnswersOf(checksRound([failedCheck, status]), round), []);
  });

  it('names no answer for a round whose failed check has a link that is no Actions job (#1323)', () => {
    assert.deepStrictEqual(noCommitAnswersOf(checksRound([elsewhere, passedCheck]), round), []);
  });

  it('names not-this-changes alone for a round sent back for a failing merged-tree check', () => {
    const merged = {
      from: OPEN,
      why: 'pull_request',
      pullRequest: fixPullRequest,
      head: firstHead,
      cause: 'merged_check',
      tip: baseTip,
    } as const;
    const batch = batchOf([
      ...openedOnTap(),
      baseChecked('b1', firstHead),
      ...answeredRound(merged, doneWith([])),
    ]);
    assert.deepStrictEqual(noCommitAnswersOf(batch, round), ['not-this-changes']);
  });

  it('names dismissed and pre-existing for a round sent back for a review', () => {
    assert.deepStrictEqual(noCommitAnswersOf(batchOf(reviewRoundEvents([])), round), [
      'dismissed',
      'pre-existing',
    ]);
  });

  it('names dismissed and pre-existing for a step the batch never ran', () => {
    const batch = batchOf([
      ...openedOnTap(),
      checksFinished('b1', firstHead),
      ...answeredRound(checksRoute(), doneWith([])),
    ]);
    assert.deepStrictEqual(noCommitAnswersOf(batch, { ...round, stepId: 'never-ran' }), [
      'dismissed',
      'pre-existing',
    ]);
  });
});

describe('settleAttempt with the answers of a route', () => {
  const since = 'c0ffee0';
  const limits = (answers: AttemptLimits['answers']): AttemptLimits => ({
    outDoc: { file: 'out.md', schema: OutDocFrontmatter },
    commitsSince: since,
    findingsRoute: { from: OPEN, findings: [{}] },
    ...(answers === undefined ? {} : { answers }),
  });
  const answering = (disposition: string): AttemptFacts => ({
    exit: { kind: 'exited', code: 0 },
    outDoc: outDoc({
      status: 'done',
      summary: 'Judged',
      dispositions: [{ disposition, why: 'src/wait.ts:12 is the order’s own cap' }],
    }),
    commits: { kind: 'counted', count: 0 },
    denials: 0,
    deniedTools: [],
    turns: 3,
  });
  const kindOf = (disposition: string, answers: AttemptLimits['answers']) =>
    settleAttempt(answering(disposition), limits(answers)).kind;

  it('accepts not-this-changes for a failing check, and refuses dismissed, which no rerun follows', () => {
    assert.equal(kindOf('not-this-changes', ['not-this-changes']), 'succeeded');
    assert.equal(kindOf('dismissed', ['not-this-changes']), 'blocked');
  });

  it('accepts dismissed and pre-existing for a finding, and refuses not-this-changes, which ends none', () => {
    const answers: AttemptLimits['answers'] = ['dismissed', 'pre-existing'];
    assert.equal(kindOf('dismissed', answers), 'succeeded');
    assert.equal(kindOf('pre-existing', answers), 'succeeded');
    assert.equal(kindOf('not-this-changes', answers), 'blocked');
  });

  it('accepts any but fixed when the route names no answers', () => {
    assert.equal(kindOf('not-this-changes', undefined), 'succeeded');
    assert.equal(kindOf('dismissed', undefined), 'succeeded');
    assert.equal(kindOf('fixed', undefined), 'blocked');
  });
});
