// A waiting sibling is named by its Brewery issue and its plan entry's title (#316); where the
// recorded plan cannot give the title, by its issue alone. The first and the second attempt of the
// plan step differ, so a title read from another attempt than the one the sub-order names is found
// out too.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { pullRequestKey } from '../../src/engine/pull-request.ts';
import { siblingSection } from '../../src/engine/sibling-pull-requests.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { PlannedSubOrder } from '../../src/schemas/plan.ts';
import { eventBuilders } from '../helpers/events.ts';

const brewery = 'alice/brewery';
const routeBy = '2026-11-01T13:00:00.000Z';
const at = '2026-10-15T12:00:00.000Z';
const libPull = 'https://github.com/acme/lib/pull/8';

const entry = (id: string, repo: string, title: string): PlannedSubOrder => ({
  id,
  title,
  repo,
  size: { lines: 200, mechanism: 'one module' },
  doneWhen: ['its test passes'],
  touches: [{ path: 'src/index.ts' }],
  dependencies: [],
  recipe: 'tdd',
  why: 'a test can pin it',
  ready: true,
});

/** The plan step's attempt `attempt` of batch 1-1, ended as `outcome` says. */
const planAttempt = (
  attempt: number,
  outcome: Extract<Event, { type: 'step.finished' }>['outcome'],
) => [
  eventBuilders['step.scheduled']({ batchId: '1-1', stepId: 'plan', attempt, deadlineAt: routeBy }),
  eventBuilders['step.started']({ at, batchId: '1-1', stepId: 'plan', attempt }),
  eventBuilders['step.finished']({ at, batchId: '1-1', stepId: 'plan', attempt, outcome }),
];

const planned = (...entries: PlannedSubOrder[]) => ({
  kind: 'succeeded' as const,
  output: JSON.parse(
    JSON.stringify({ status: 'done', summary: 'A plan', assumptions: [], subOrders: entries }),
  ),
});

/**
 * Order #1 split into #2 in acme/lib, which has a pull request, and #3 in acme/web, which waits for
 * it; sub-order #3 names the entry `web` of the plan attempt `attempt`.
 */
const stateWith = (plan: Event[], attempt: number) =>
  fold([
    eventBuilders['batch.ordered']({ batchId: '1-1', order: { issue: 1 }, routeBy }),
    ...plan,
    eventBuilders['order.decomposed']({
      batchId: '1-1',
      subOrders: [
        { issue: 2, repo: 'acme/lib', entry: 'lib' },
        { issue: 3, repo: 'acme/web', entry: 'web' },
      ],
      dependencies: [{ subOrder: 3, blockedBy: 2, kind: 'code' }],
      plan: { stepId: 'plan', attempt },
    }),
    eventBuilders['batch.on_tap']({ batchId: '1-1', pullRequests: [] }),
    eventBuilders['batch.ordered']({
      batchId: '2-1',
      order: { issue: 2 },
      parentBatchId: '1-1',
      routeBy,
    }),
    eventBuilders['effect.applied']({
      key: effectKey.encode(pullRequestKey('2-1')),
      result: libPull,
    }),
    eventBuilders['batch.on_tap']({ batchId: '2-1', pullRequests: [libPull] }),
  ]);

const lineOf = (state: ReturnType<typeof stateWith>): string =>
  (siblingSection(state, '2-1', () => 'public', brewery) ?? '').split('\n')[3] ?? '';

describe('the title of a waiting sibling comes from the plan its sub-order names (#316)', () => {
  const both = [
    entry('lib', 'acme/lib', 'Add the lib'),
    entry('web', 'acme/web', 'Add the web flag'),
  ];

  it('names it by the title of its entry in the attempt of the plan it names', () => {
    const state = stateWith(
      [
        ...planAttempt(
          1,
          planned(
            entry('lib', 'acme/lib', 'Add the lib'),
            entry('web', 'acme/web', 'An older title'),
          ),
        ),
        ...planAttempt(2, planned(...both)),
      ],
      2,
    );
    assert.equal(
      lineOf(state),
      '2. alice/brewery#3: Add the web flag: not opened yet, merge after this pull request merges.',
    );
  });

  it('names it by its issue alone when the attempt of the plan ended failed', () => {
    const failed = { kind: 'failed' as const, retryable: false, reason: 'it ran out of turns' };
    const state = stateWith([...planAttempt(1, planned(...both)), ...planAttempt(2, failed)], 2);
    assert.equal(
      lineOf(state),
      '2. alice/brewery#3: not opened yet, merge after this pull request merges.',
    );
  });

  it('names it by its issue alone when the plan holds no entry of its id', () => {
    const state = stateWith(planAttempt(1, planned(entry('lib', 'acme/lib', 'Add the lib'))), 1);
    assert.equal(
      lineOf(state),
      '2. alice/brewery#3: not opened yet, merge after this pull request merges.',
    );
  });
});

describe('the title is cleaned as any model text in a pull request body is (#316)', () => {
  it('leaves out the @ of a mention in a title', () => {
    const titled = entry('web', 'acme/web', 'Fix the flag for @octocat');
    const state = stateWith(
      planAttempt(1, planned(entry('lib', 'acme/lib', 'Add the lib'), titled)),
      1,
    );
    const line = lineOf(state);
    assert.ok(!line.includes('@octocat'), line);
    assert.match(line, /^2\. alice\/brewery#3: .*octocat/);
  });
});
