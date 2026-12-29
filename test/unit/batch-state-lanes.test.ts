// What a person reads a batch as, by `batchState` and `waitingWords` themselves:
// each lane, each Stuck reason and each thing a batch waits for has its own case.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  type BatchState,
  batchState,
  stateWords,
  type WaitingFor,
  waitingWords,
} from '../../src/engine/batch-state.ts';
import type { Attempt, Batch, Lane, Step } from '../../src/engine/fold.ts';
import type { SubOrderRow } from '../../src/engine/order-end.ts';
import type { StuckReason } from '../../src/schemas/events.ts';

const at = '2026-11-12T12:00:00.000Z';
const lib = 'https://github.com/acme/lib/pull/4';
const web = 'https://github.com/acme/web/pull/7';
const sha = 'c'.repeat(40);

const batch = (lane: Lane, fields: Partial<Batch> = {}): Batch => ({
  id: '1-1',
  issue: 1,
  recipe: { name: 'nip', reason: 'label', source: 'label' },
  lane,
  steps: new Map(),
  rewinds: [],
  ...fields,
});
const scheduled = (attempt: number): Attempt => ({ phase: 'scheduled', attempt, deadlineAt: at });
const started = (attempt: number): Attempt => ({
  phase: 'started',
  startedAt: at,
  attempt,
  deadlineAt: at,
});
const finished = (attempt: number, output: Record<string, string> | null = null): Attempt => ({
  phase: 'finished',
  finishedAt: at,
  startedAt: at,
  attempt,
  deadlineAt: at,
  outcome: { kind: 'succeeded', output },
});
const stepOf = (id: string, ...attempts: Attempt[]): [string, Step] => [
  id,
  { id, inputs: [], attempts: new Map(attempts.map((each) => [each.attempt, each])) },
];
const brewingWith = (...steps: [string, Step][]): Batch =>
  batch({ kind: 'brewing' }, { steps: new Map(steps) });

const stuck = (reason: StuckReason): Lane => ({
  kind: 'stuck',
  reason,
  options: ['retry', 'cancel'],
  remindAt: at,
});
const approval = {
  stepId: 'plan',
  attempt: 1,
  plan: 'a'.repeat(64),
  by: 'ann',
  via: 'terminal',
  at,
} as const;
const row = (subOrder: number, fields: Partial<SubOrderRow> = {}): SubOrderRow => ({
  subOrder,
  repo: 'acme/lib',
  state: 'none',
  ...fields,
});

describe('batchState: the lanes (ADR 0385)', () => {
  it('reads an Ordered batch as queued', () => {
    assert.deepEqual(batchState(batch({ kind: 'ordered', routeBy: at })), { kind: 'queued' });
  });

  it('reads a Conditioning batch as queued, whatever it waits on', () => {
    const waiting = batch({
      kind: 'conditioning',
      on: { kind: 'sibling', batchId: '2-1' },
      remindAt: at,
    });
    assert.deepEqual(batchState(waiting), { kind: 'queued' });
  });

  it('reads a Brewing batch with no attempt under way as running (ADR 0429)', () => {
    assert.deepEqual(batchState(batch({ kind: 'brewing' })), { kind: 'running' });
    assert.deepEqual(batchState(brewingWith(stepOf('implement', finished(1)))), {
      kind: 'running',
    });
  });

  it('reads a Brewing batch whose only attempts are scheduled as ready (ADR 0429)', () => {
    assert.deepEqual(batchState(brewingWith(stepOf('implement', scheduled(1)))), { kind: 'ready' });
    assert.deepEqual(
      batchState(brewingWith(stepOf('implement', scheduled(1)), stepOf('review', scheduled(1)))),
      { kind: 'ready' },
    );
  });

  it('reads a Brewing batch with an attempt started as running, though another is scheduled', () => {
    assert.deepEqual(batchState(brewingWith(stepOf('implement', started(1)))), { kind: 'running' });
    assert.deepEqual(
      batchState(brewingWith(stepOf('implement', started(1)), stepOf('review', scheduled(1)))),
      { kind: 'running' },
    );
  });

  it('reads a Brewing batch that retries a step after a finished attempt as ready', () => {
    assert.deepEqual(batchState(brewingWith(stepOf('implement', finished(1), scheduled(2)))), {
      kind: 'ready',
    });
  });

  it('reads a Cancelled batch as done, by whom and by what', () => {
    assert.deepEqual(batchState(batch({ kind: 'cancelled', by: 'ann', via: 'terminal' })), {
      kind: 'done',
      how: { kind: 'cancelled', by: 'ann', via: 'terminal' },
    });
  });

  it('throws for a lane this Foedrum cannot read', () => {
    assert.throws(
      () => batchState(batch({ kind: 'mystery' } as unknown as Lane)),
      /Unhandled lane \{"kind":"mystery"\}/,
    );
  });
});

describe('batchState: a batch On tap (ADR 0385, ADR 0281)', () => {
  const onTap = (pullRequests: string[], fields: Partial<Batch> = {}): Batch =>
    batch({ kind: 'on_tap', pullRequests }, fields);

  it('waits for a person to merge the pull requests that are still open', () => {
    const half = onTap([lib, web], { pullRequestEnds: { [lib]: 'merged' } });
    assert.deepEqual(batchState(half), {
      kind: 'waiting',
      for: { kind: 'merge', pullRequests: [web] },
    });
    assert.deepEqual(batchState(onTap([lib, web])), {
      kind: 'waiting',
      for: { kind: 'merge', pullRequests: [lib, web] },
    });
  });

  it('reads a batch whose pull requests all ended as done, merged and closed apart', () => {
    const ended = onTap([lib, web], { pullRequestEnds: { [lib]: 'merged', [web]: 'closed' } });
    assert.deepEqual(batchState(ended), {
      kind: 'done',
      how: { kind: 'pull_requests', merged: [lib], closed: [web] },
    });
  });

  it('reads a batch with no pull request, no approved plan and no sub-order as done without one', () => {
    assert.deepEqual(batchState(onTap([])), { kind: 'done', how: { kind: 'no_pull_request' } });
  });

  it('reads a batch a human gate sent on as done without a pull request, not as a split plan', () => {
    const gated = onTap([], {
      approval,
      steps: new Map([stepOf('plan', finished(1, { gate: 'human' }))]),
    });
    assert.deepEqual(batchState(gated), { kind: 'done', how: { kind: 'no_pull_request' } });
  });

  it('reads an approved plan with no sub-order rows yet as running, naming none', () => {
    assert.deepEqual(batchState(onTap([], { approval })), { kind: 'running', subOrders: [] });
  });

  it('reads an approved plan whose sub-orders all merged as done by its sub-orders', () => {
    const rows = [
      row(2, { state: 'merged', pullRequest: lib }),
      row(3, { state: 'merged', pullRequest: web }),
    ];
    assert.deepEqual(batchState(onTap([], { approval }), rows), {
      kind: 'done',
      how: { kind: 'sub_orders' },
    });
  });

  it('waits on the sub-orders that keep the order open', () => {
    const rows = [
      row(2, { state: 'merged', pullRequest: lib }),
      row(3, { state: 'closed', pullRequest: web, left: 'closed without merging' }),
      row(4, { left: 'cancelled' }),
    ];
    assert.deepEqual(batchState(onTap([], { approval }), rows), {
      kind: 'waiting',
      for: { kind: 'open_order', subOrders: [3, 4] },
    });
  });

  it('reads sub-orders that only wait as running, naming them in merge order', () => {
    const rows = [
      row(16, { now: { kind: 'running' } }),
      row(15, { state: 'merged', pullRequest: lib }),
      row(17, { now: { kind: 'queued' } }),
    ];
    assert.deepEqual(batchState(onTap([], { approval }), rows), {
      kind: 'running',
      subOrders: [16, 15, 17],
    });
  });

  it('lets an open pull request come before the sub-orders', () => {
    const rows = [row(2, { state: 'merged', pullRequest: lib })];
    assert.deepEqual(batchState(onTap([web], { approval }), rows), {
      kind: 'waiting',
      for: { kind: 'merge', pullRequests: [web] },
    });
  });
});

describe('batchState: a Stuck batch, by its reason (ADR 0385)', () => {
  const waitsFor = (reason: StuckReason, planned?: Partial<Batch>): WaitingFor => {
    const state = batchState(batch(stuck(reason), planned));
    assert.equal(state.kind, 'waiting');
    return (state as Extract<BatchState, { kind: 'waiting' }>).for;
  };
  const question = { q: 'Which?', options: ['a', 'b'], recommended: 'a', whyBlocking: 'unclear' };

  // A proof held because its source issue changed, spread in so that the record
  // type-checks before and after the union holds the kind.
  const proofChangedRows: Record<'proof_changed', [StuckReason, WaitingFor]> = {
    proof_changed: [
      {
        kind: 'proof_changed',
        stepId: 'prove',
        attempt: 2,
        repo: 'acme/web',
        issue: 908,
        changes: [{ what: 'body', by: 'stranger', at }],
        more: 0,
        upTo: at,
      } as unknown as StuckReason,
      { kind: 'answer' },
    ],
  };

  /** Every reason, so a new one fails to typecheck here until it has a case. */
  const reasons: Record<Exclude<StuckReason['kind'], 'plan_review'>, [StuckReason, WaitingFor]> = {
    ...proofChangedRows,
    needs_input: [
      { kind: 'needs_input', stepId: 'plan', questions: [question] },
      { kind: 'answer' },
    ],
    sanitize: [
      {
        kind: 'sanitize',
        stepId: 'plan',
        found: [
          {
            part: { what: 'issue' },
            by: 'stranger',
            at: '2026-11-10T11:00:00Z',
            line: 2,
            kind: 'GitHub token',
          },
        ],
        more: 0,
      },
      { kind: 'answer' },
    ],
    order_changed: [
      {
        kind: 'order_changed',
        stepId: 'plan',
        changes: [{ what: 'title', at }],
        more: 0,
        upTo: at,
      },
      { kind: 'answer' },
    ],
    head_moved: [
      {
        kind: 'head_moved',
        stepId: 'plan',
        approved: 'a'.repeat(40),
        now: 'b'.repeat(40),
      },
      { kind: 'failure' },
    ],
    push_refused: [
      {
        kind: 'push_refused',
        stepId: 'open',
        commit: sha,
        findings: [{ commit: sha, place: 'notes.txt', kind: 'GitHub token' }],
        more: 0,
      },
      { kind: 'answer' },
    ],
    guest_brief: [{ kind: 'guest_brief', stepId: 'taste' }, { kind: 'answer' }],
    broken_project: [
      {
        kind: 'broken_project',
        repo: 'acme/web',
        commit: sha,
        digest: 'd'.repeat(64),
        files: [{ path: '.foedrum/lenses/security.md', problem: 'no heading' }],
        more: 0,
        askedAt: at,
      },
      { kind: 'answer' },
    ],
    waiting_for_session: [{ kind: 'waiting_for_session', stepId: 'plan' }, { kind: 'session' }],
    stopped: [
      { kind: 'stopped', stepId: 'plan', by: 'ann', via: 'terminal' },
      { kind: 'stopped', by: 'ann' },
    ],
    blocked: [
      { kind: 'blocked', stepId: 'plan', blockerKind: 'environment', summary: 'CI is down' },
      { kind: 'failure' },
    ],
    attempts_exhausted: [
      { kind: 'attempts_exhausted', stepId: 'plan', attempts: 3, lastReason: 'tests fail' },
      { kind: 'failure' },
    ],
    deadline_passed: [
      { kind: 'deadline_passed', stepId: 'plan', deadlineAt: at },
      { kind: 'failure' },
    ],
    failing: [
      { kind: 'failing', stepId: 'plan', pass: 'drive', summary: 'git failed', since: at },
      { kind: 'failure' },
    ],
    stalled: [
      { kind: 'stalled', stepId: 'plan', lastProgressAt: at, turnsWithoutProgress: 0 },
      { kind: 'failure' },
    ],
    routing: [{ kind: 'routing', deadlineAt: at }, { kind: 'failure' }],
    pull_request_failed: [
      {
        kind: 'pull_request_failed',
        stepId: 'open',
        pullRequest: lib,
        head: sha,
        rounds: 2,
        failed: [],
        more: 0,
      },
      { kind: 'failure' },
    ],
  };

  for (const [kind, [reason, waiting]] of Object.entries(reasons)) {
    it(`reads ${kind} as waiting for a person: ${waiting.kind}`, () => {
      assert.deepEqual(waitsFor(reason), waiting);
    });
  }

  it('reads a plan waiting for review as waiting for the plan to be approved', () => {
    const plan = { kind: 'plan_review', stepId: 'plan', attempt: 1 } as const;
    assert.deepEqual(waitsFor(plan), { kind: 'approve' });
    const planned = { steps: new Map([stepOf('plan', finished(1, { summary: 'a plan' }))]) };
    assert.deepEqual(waitsFor(plan, planned), { kind: 'approve' });
  });

  it('reads a human gate waiting for review as waiting for a go', () => {
    const plan = { kind: 'plan_review', stepId: 'plan', attempt: 1 } as const;
    const gated = { steps: new Map([stepOf('plan', finished(1, { gate: 'human' }))]) };
    assert.deepEqual(waitsFor(plan, gated), { kind: 'go' });
  });

  it('throws for a Stuck reason this Foedrum cannot read', () => {
    assert.throws(
      () => batchState(batch(stuck({ kind: 'mystery' } as unknown as StuckReason))),
      /Unhandled stuck reason \{"kind":"mystery"\}/,
    );
  });
});

describe('waitingWords (ADR 0385)', () => {
  const name = (login: string): string => `@${login}`;
  const words: [WaitingFor, string][] = [
    [{ kind: 'approve' }, 'approve the plan'],
    [{ kind: 'go' }, 'give your go'],
    [{ kind: 'answer' }, 'answer a question'],
    [{ kind: 'session' }, 'open its session'],
    [{ kind: 'stopped', by: 'ann' }, 'stopped by @ann (retry or cancel)'],
    [{ kind: 'failure' }, 'look at a failure'],
    [{ kind: 'merge', pullRequests: [lib] }, 'merge a pull request'],
    [{ kind: 'open_order', subOrders: [2, 3] }, 'see to what keeps the order open'],
  ];

  for (const [waiting, said] of words) {
    it(`says ${waiting.kind}: ${said}`, () => {
      assert.equal(waitingWords(waiting, name), said);
    });
  }

  it('names the person as its surface tells a login', () => {
    assert.equal(
      waitingWords({ kind: 'stopped', by: 'ann' }, (login) => login),
      'stopped by ann (retry or cancel)',
    );
  });

  it('never calls the name for words that name no one', () => {
    for (const [waiting] of words.filter(([each]) => each.kind !== 'stopped')) {
      assert.doesNotThrow(() =>
        waitingWords(waiting, () => {
          throw new Error('named a person');
        }),
      );
    }
  });
});

describe('the words of a state (ADR 0385, ADR 0429)', () => {
  it('has the words foedrum status writes for each state', () => {
    assert.deepEqual(stateWords, {
      ready: 'ready',
      running: 'running',
      queued: 'queued',
      waiting: 'waiting for you',
      done: 'done',
    });
  });
});
