// A batch closed by the verdict of a check of a bug report: `foedrum status` shows it as
// closed by its verdict with who answered, and its release comments the verdict and its evidence on
// the report and closes it, each effect once in the ledger, even when serve stopped between them.
// Pure: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { statusRow } from '../../src/cli/status.ts';
import type { Batch, State } from '../../src/engine/fold.ts';
import { emptyState } from '../../src/engine/fold.ts';
import {
  type ClaimEffect,
  type ClaimedBatch,
  claimEffectsDue,
  claimStanding,
  type DueClaimEffect,
  type PullRequestState,
} from '../../src/engine/issue-claims.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';

const evidence = [
  'order 212 built the fix and its pull request merged',
  'decide.ts line 1919 refuses the input the report sends',
];
const closed = { verdict: 'not_a_bug', evidence } as const;

const batch = (fields: Partial<Batch> = {}): Batch => ({
  id: 'api-100',
  issue: 100,
  repo: 'acme/api',
  recipe: { name: 'report', reason: 'label', source: 'label' },
  lane: { kind: 'on_tap', pullRequests: [] },
  steps: new Map(),
  rewinds: [],
  ...fields,
});
const stateOf = (one: Batch): State => ({ ...emptyState, batches: new Map([[one.id, one]]) });

describe('a batch closed by its verdict, in foedrum status and the status comment (ADR 1730)', () => {
  const answered = batch({ closed: { ...closed, by: 'ann', via: 'terminal' } });

  it('reads done, closed by its verdict, with no person and no surface', () => {
    const [state, detail] = statusRow(stateOf(answered), answered).slice(2);
    assert.equal(state, 'done');
    assert.match(detail ?? '', /closed/);
    assert.match(detail ?? '', /not_a_bug/);
    assert.doesNotMatch(detail ?? '', /\bann\b|terminal|\bvia\b/);
  });

  it('reads done, closed by its verdict, naming the agent that answered with --as', () => {
    const typed = batch({
      closed: { ...closed, by: 'ann as foedrum-consultant', via: 'terminal' },
    });
    const [state, detail] = statusRow(stateOf(typed), typed).slice(2);
    assert.equal(state, 'done');
    assert.equal(detail, 'closed the report with the verdict not_a_bug by foedrum-consultant');
  });

  it('reads done with its verdict in the status comment', () => {
    assert.match(renderStatus(answered), /\*\*Done\*\*: .*not_a_bug/);
  });

  it('reads a batch on tap with no pull request and no close as before: regression test', () => {
    const open = batch();
    assert.deepEqual(statusRow(stateOf(open), open).slice(2), ['done', 'no pull request']);
  });
});

describe('the release of a claimed batch closed by its verdict (ADR 1730)', () => {
  const claimant = { brewery: 'acme/brewery', login: 'brewer' };
  const pullRequest = (): PullRequestState => 'open';
  const claimed = (fields: Partial<ClaimedBatch> = {}): ClaimedBatch => ({
    batchId: 'api-100',
    repo: 'acme/api',
    issue: 100,
    lane: { kind: 'on_tap', pullRequests: [] },
    order: { issue: 212 },
    intakeLabel: 'foedrum:brew',
    ...fields,
  });
  const dueOf = (fields: Partial<ClaimedBatch> = {}) =>
    claimEffectsDue(claimed(fields), claimant, pullRequest);
  const onReport = (effect: ClaimEffect) =>
    'repo' in effect && effect.repo === 'acme/api' && 'issue' in effect && effect.issue === 100;
  const closes = ({ effect }: DueClaimEffect) =>
    effect.kind === 'issue_state' && effect.state === 'closed' && onReport(effect);

  it('comments the verdict and each line of its evidence on the report', () => {
    const body = dueOf({ closed })
      .flatMap(({ effect }) => (effect.kind === 'comment' && onReport(effect) ? [effect.body] : []))
      .join('\n');
    assert.match(body, /not[_ ]a[_ ]bug/i);
    for (const line of evidence) assert.ok(body.includes(line), `${line} is not in:\n${body}`);
  });

  it('closes the report, and releases the claim last', () => {
    const due = dueOf({ closed });
    assert.ok(due.some(closes), JSON.stringify(due));
    assert.equal(due.at(-1)?.effect.kind, 'release_ref');
    const keys = due.map(({ key }) => key.effect);
    assert.equal(new Set(keys).size, keys.length, keys.join(', '));
  });

  it('closes no report for a batch on tap with no pull request that was not closed: regression test', () => {
    const due = dueOf();
    assert.equal(
      due.some(({ effect }) => effect.kind === 'issue_state' && onReport(effect)),
      false,
    );
    assert.equal(due.at(-1)?.effect.kind, 'release_ref');
  });

  it('is releasing until the close is applied, as after a serve stopped between its effects', () => {
    const due = dueOf({ closed });
    const close = due.find(closes);
    assert.ok(close !== undefined, JSON.stringify(due));
    const without = (applied: string) => (key: { effect: string }) => key.effect !== applied;
    assert.equal(
      claimStanding(claimed({ closed }), pullRequest, without(close.key.effect)),
      'releasing',
    );
    assert.equal(
      claimStanding(claimed({ closed }), pullRequest, () => true),
      'released',
    );
  });
});
