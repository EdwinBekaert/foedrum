// What a person reads a batch as: ready, running, waiting for you, queued or done, the
// same in `foedrum status` and the status comment.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { describeLane, statusRow } from '../../src/cli/status.ts';
import {
  type Attempt,
  type Batch,
  emptyState,
  type Lane,
  type State,
  type Step,
} from '../../src/engine/fold.ts';
import type { SubOrderRow } from '../../src/engine/order-end.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';

const at = '2026-11-12T12:00:00.000Z';
const lib = 'https://github.com/acme/lib/pull/4';
const web = 'https://github.com/acme/web/pull/7';

const batch = (lane: Lane, fields: Partial<Batch> = {}): Batch => ({
  id: '1-1',
  issue: 1,
  recipe: { name: 'nip', reason: 'label', source: 'label' },
  lane,
  steps: new Map(),
  rewinds: [],
  ...fields,
});
const stateOf = (one: Batch): State => ({ ...emptyState, batches: new Map([[one.id, one]]) });
/** The state and what follows it in `foedrum status`. */
const statusOf = (one: Batch): string[] => statusRow(stateOf(one), one).slice(2);
/** The status comment's first block, the state's. */
const stateBlockOf = (
  one: Batch,
  rows: readonly SubOrderRow[] = [],
  subIssues?: readonly number[],
): string[] =>
  (
    renderStatus(
      one,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      [],
      undefined,
      undefined,
      subIssues,
      rows,
    ).split('\n\n')[1] ?? ''
  ).split('\n');
const scheduled = (attempt: number): Attempt => ({ phase: 'scheduled', attempt, deadlineAt: at });
const started = (attempt: number): Attempt => ({
  phase: 'started',
  startedAt: '2026-10-15T12:00:00.000Z',
  attempt,
  deadlineAt: at,
});
const failedAttempt = (attempt: number): Attempt => ({
  phase: 'finished',
  finishedAt: '2026-10-15T12:00:00.000Z',
  startedAt: '2026-10-15T12:00:00.000Z',
  attempt,
  deadlineAt: at,
  outcome: { kind: 'failed', retryable: true, reason: 'tests fail' },
});
const stepOf = (id: string, ...attempts: Attempt[]): [string, Step] => [
  id,
  { id, inputs: [], attempts: new Map(attempts.map((each) => [each.attempt, each])) },
];
/** A Brewing batch with `steps`, each by its attempts. */
const brewingWith = (...steps: [string, Step][]): Batch =>
  batch({ kind: 'brewing' }, { steps: new Map(steps) });
const planReview: Lane = {
  kind: 'stuck',
  reason: { kind: 'plan_review', stepId: 'plan', attempt: 1 },
  options: ['approve', 'lauter', 'retry', 'cancel'],
  remindAt: at,
};
const approval = {
  stepId: 'plan',
  attempt: 1,
  plan: 'a'.repeat(64),
  by: 'ann',
  via: 'terminal',
  at,
} as const;

describe('the state a person reads a batch as (ADR 0385)', () => {
  /** Rack's batch after its human gate, whose attempt is a gate's, not a plan. */
  const gated = (lane: Lane, fields: Partial<Batch> = {}): Batch =>
    batch(lane, {
      steps: new Map([
        [
          'plan',
          {
            id: 'plan',
            inputs: [],
            attempts: new Map([
              [
                1,
                {
                  phase: 'finished',
                  finishedAt: '2026-10-15T12:00:00.000Z',
                  startedAt: '2026-10-15T12:00:00.000Z',
                  attempt: 1,
                  deadlineAt: at,
                  outcome: { kind: 'succeeded', output: { gate: 'human' } },
                },
              ],
            ]),
          },
        ],
      ]),
      ...fields,
    });

  it('a finished rack batch reads done, with no sub-orders to brew (ADR 0383)', () => {
    const finished = gated({ kind: 'on_tap', pullRequests: [] }, { approval });
    assert.deepEqual(statusOf(finished), ['done', 'no pull request']);
  });

  it('a batch at a human gate reads waiting for you to give your go, not to approve a plan (ADR 0383)', () => {
    const [state = '', detail = '', ...more] = statusOf(gated(planReview));
    assert.equal(state, 'waiting for you');
    assert.ok(detail.startsWith('give your go: '), detail);
    assert.ok(detail.endsWith(' (foedrum stuck)'), detail);
    assert.ok(detail.slice('give your go: '.length).includes('plan'), detail);
    assert.deepEqual(more, []);
  });

  it('a plan waiting for review reads waiting for you in foedrum status', () => {
    const [state = '', detail = '', ...more] = statusOf(batch(planReview));
    assert.equal(state, 'waiting for you');
    assert.ok(detail.startsWith('approve the plan: '), detail);
    assert.ok(detail.endsWith(' (foedrum stuck)'), detail);
    const sentence = detail.slice('approve the plan: '.length);
    assert.ok(sentence.includes('plan'), detail);
    assert.ok(sentence.includes('review'), detail);
    assert.deepEqual(more, []);
  });

  it('a batch whose pull requests all merged reads done in foedrum status', () => {
    const merged = batch(
      { kind: 'on_tap', pullRequests: [lib, web] },
      { pullRequestEnds: { [lib]: 'merged', [web]: 'merged' } },
    );
    assert.deepEqual(statusOf(merged), ['done', `merged: ${lib} ${web}`]);
  });

  it('the status comment shows one done line when every sub-order merged', () => {
    const split = batch({ kind: 'on_tap', pullRequests: [] }, { approval, decomposed: true });
    const rows: SubOrderRow[] = [
      { subOrder: 2, repo: 'acme/lib', pullRequest: lib, state: 'merged' },
      { subOrder: 3, repo: 'acme/web', pullRequest: web, state: 'merged' },
    ];
    const block = stateBlockOf(split, rows);
    assert.deepEqual(
      block.filter((line) => /\*\*/.test(line)),
      ['🍻 **Done**: every sub-order merged'],
    );
  });

  it('the status comment and foedrum status show the same state for a batch', () => {
    const lanes: [Batch, string][] = [
      [batch({ kind: 'ordered', routeBy: at }), 'queued'],
      [batch({ kind: 'brewing' }), 'running'],
      [brewingWith(stepOf('plan', started(1))), 'running'],
      [brewingWith(stepOf('plan', scheduled(1))), 'ready'],
      [
        batch({ kind: 'conditioning', on: { kind: 'sibling', batchId: '2-1' }, remindAt: at }),
        'queued',
      ],
      [batch(planReview), 'waiting for you'],
      [batch({ kind: 'on_tap', pullRequests: [lib] }), 'waiting for you'],
      [
        batch({ kind: 'on_tap', pullRequests: [lib] }, { pullRequestEnds: { [lib]: 'closed' } }),
        'done',
      ],
      [batch({ kind: 'cancelled', by: 'ann', via: 'terminal' }), 'done'],
    ];
    for (const [one, words] of lanes) {
      const [shown] = statusOf(one);
      const head = stateBlockOf(one)[0]
        ?.match(/\*\*(.+?)\*\*/)?.[1]
        ?.toLowerCase();
      assert.equal(shown, words, one.lane.kind);
      assert.equal(head, shown, one.lane.kind);
    }
  });

  it('a Brewing batch none of whose attempts has started reads ready in foedrum status, and names the attempt that waits (ADR 0456)', () => {
    const fresh = brewingWith(stepOf('gauge', scheduled(2)));
    assert.deepEqual(statusOf(fresh), ['ready', 'gauge #2 is scheduled, not started yet']);
  });

  it('the status comment says Ready and names the attempt that waits, and not Running (ADR 0456)', () => {
    const fresh = brewingWith(stepOf('gauge', scheduled(2)));
    const block = stateBlockOf(fresh);
    assert.match(block[0] ?? '', /^\S+ \*\*Ready\*\*: gauge #2 is scheduled, not started yet$/);
    assert.doesNotMatch(block.join('\n'), /Running/);
  });

  it('a step retried with no driver running reads ready though its earlier attempt started, and names the new attempt (ADR 0456)', () => {
    const retried = brewingWith(stepOf('implement', failedAttempt(1), scheduled(2)));
    assert.equal(statusOf(retried)[0], 'ready');
    assert.deepEqual(statusOf(retried), ['ready', 'implement #2 is scheduled, not started yet']);
    assert.match(
      stateBlockOf(retried)[0] ?? '',
      /^\S+ \*\*Ready\*\*: implement #2 is scheduled, not started yet$/,
    );
  });

  it('a batch with several steps scheduled and none started reads ready', () => {
    const two = brewingWith(stepOf('implement', scheduled(1)), stepOf('review', scheduled(1)));
    assert.equal(statusOf(two)[0], 'ready');
  });

  it('a Brewing batch with an attempt started reads running, as before: regression test', () => {
    const brewing = brewingWith(stepOf('implement', started(1)));
    assert.deepEqual(statusOf(brewing), ['running', 'implement #1 started']);
    assert.equal(stateBlockOf(brewing)[0], '🍺 **Running**');
  });

  it('a retried step whose new attempt started reads running: regression test', () => {
    const retried = brewingWith(stepOf('implement', failedAttempt(1), started(2)));
    assert.deepEqual(statusOf(retried), ['running', 'implement #2 started']);
  });

  it('a Brewing batch with one attempt started and another only scheduled reads running: regression test', () => {
    const parallel = brewingWith(stepOf('implement', started(1)), stepOf('review', scheduled(1)));
    assert.deepEqual(statusOf(parallel), ['running', 'implement #1 started, review #1 scheduled']);
  });

  it('a Brewing batch between steps, with no attempt under way, reads running, as before: regression test', () => {
    const between = brewingWith(stepOf('implement', failedAttempt(1)));
    assert.deepEqual(statusOf(between), ['running', 'between steps']);
  });

  it('a Ready batch is still in the brewing lane in foedrum status: regression test', () => {
    const fresh = brewingWith(stepOf('implement', scheduled(1)));
    assert.deepEqual(describeLane(fresh, '#1'), {
      lane: 'brewing',
      detail: 'implement #1 scheduled',
    });
  });

  it("a running split order names its sub-orders' rows before the plan's sub-issues: regression test", () => {
    const split = batch({ kind: 'on_tap', pullRequests: [] }, { approval, decomposed: true });
    const rows: SubOrderRow[] = [
      { subOrder: 16, repo: 'acme/web', state: 'none', now: { kind: 'running' } },
      { subOrder: 15, repo: 'acme/lib', state: 'none', now: { kind: 'queued' } },
    ];
    const running = '🍺 **Running**: the sub-orders brew';
    assert.equal(
      stateBlockOf(split, rows, [8, 9])[0],
      `${running} (#16, #15); plan approved by a person (terminal)`,
    );
    assert.equal(
      stateBlockOf(split, [], [8, 9])[0],
      `${running} (#8, #9); plan approved by a person (terminal)`,
    );
  });

  it('a cancelled batch reads done, cancelled', () => {
    const cancelled = batch({ kind: 'cancelled', by: 'ann', via: 'terminal' });
    assert.deepEqual(statusOf(cancelled), ['done', 'cancelled']);
    assert.equal(stateBlockOf(cancelled)[0], '🚫 **Done**: cancelled by a person (terminal)');
  });

  it('a batch cancelled with --as reads done, cancelled by the name only', () => {
    const cancelled = batch({
      kind: 'cancelled',
      by: 'ann as foedrum-consultant',
      via: 'terminal',
    });
    assert.deepEqual(statusOf(cancelled), ['done', 'cancelled by foedrum-consultant']);
  });
});
