// A person's retry of a push the remote refused (ADR 0543): the Stuck reason keeps the mark, the
// retry counts it, each retry's push has a key of its own, and the readers take the latest push.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Context, decide } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { latestPush, recordedPushes, retriedPush } from '../../src/engine/pull-request.ts';
import {
  type BranchPush,
  type PullRequestHost,
  pullRequestActions,
} from '../../src/engine/pull-request-actions.ts';
import { stuckLines } from '../../src/engine/stuck-text.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import { orderedWith, scheduled, step } from '../helpers/open-pull-request.ts';

const tip = 'c'.repeat(40);
const branch = 'foedrum/acme.brewery/12-1/acme.api';
const from = 'refs/heads/foedrum/12-1/implement/1';
const action = { batchId: '12-1', stepId: 'open-pull-request', attempt: 1 };
const by = { by: 'ada', via: 'terminal' } as const;
const context: Context = {
  now: new Date('2026-12-04T12:00:00.000Z'),
  reminderMs: 48 * hour,
  routingMs: hour,
  recipes: fakeRecipes({ ale: fakeRecipe({ steps: ['open-pull-request'] }) }),
};
const keyOf = (effect: string) => effectKey.encode({ batchId: '12-1', effect });
// What the plan of the action reads never calls the remote or the code host: each call fails.
const unused = async (): Promise<never> => assert.fail('the plan calls no remote or code host');
const unusedTarget: BranchPush = {
  commit: unused,
  isAncestor: unused,
  baseTip: unused,
  remoteTip: unused,
  push: unused,
  replace: unused,
  secretScan: unused,
  touchedFiles: unused,
  changedLines: unused,
  fileAt: unused,
};
const unusedHost: PullRequestHost = { find: unused, open: unused, body: unused, update: unused };
const pushed = { branch, commit: tip, from };
const refusedAs = (reason: string) => ({ ...pushed, rejected: reason });

const opening = (attempt: number): Event[] => [
  scheduled('12-1', 'open-pull-request', attempt),
  ...step('12-1', 'open-pull-request', attempt).slice(0, 1),
];

/** The ledger of a batch whose attempts of open-pull-request ended blocked, and a person retried each. */
const retriedAfter = (
  stops: { rejected?: true; effect?: [string, unknown] }[],
  brewed: Event[] = [],
): Event[] => {
  const events: Event[] = [...orderedWith('12-1', 'ale', 12), ...brewed];
  const take = (command: Parameters<typeof decide>[1]) => {
    const decision = decide(fold(events), command, context);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    if (decision.kind === 'accepted') events.push(...decision.events);
  };
  stops.forEach(({ rejected, effect }, at) => {
    // The first attempt is scheduled here; a retry schedules the next itself.
    events.push(...opening(at + 1).slice(at === 0 ? 0 : 1));
    if (effect !== undefined)
      events.push(eventBuilders['effect.applied']({ key: effect[0], result: effect[1] }));
    const ending = {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: 'the remote refused',
      ...(rejected === undefined ? {} : { rejected }),
    } as const;
    take({ kind: 'finish', ...action, attempt: at + 1, ending });
    take({ kind: 'retry', batchId: '12-1', ...by });
  });
  return events;
};

describe('a retry of a push the remote refused (ADR 0543)', () => {
  it('counts the retry of a stop on a refused push, and no other retry of a blocked step', () => {
    const refused = [
      { rejected: true as const, effect: [keyOf('push'), refusedAs('no')] as [string, unknown] },
    ];
    assert.equal(fold(retriedAfter(refused)).batches.get('12-1')?.pushRetries, 1);
    assert.equal(fold(retriedAfter([{}])).batches.get('12-1')?.pushRetries, undefined);
  });

  it('reads the latest retry whose push is recorded, and a first push before any', () => {
    const state = fold([
      ...retriedAfter([
        { rejected: true, effect: [keyOf('push'), refusedAs('first')] },
        { rejected: true, effect: [keyOf('push.again.1'), refusedAs('second')] },
      ]),
    ]);
    // Two retries are counted, and only the first retry's push is recorded: the second is to come.
    assert.equal(state.batches.get('12-1')?.pushRetries, 2);
    assert.equal(retriedPush(state, '12-1', 1), 1);
    assert.deepEqual(latestPush(state, '12-1'), refusedAs('second'));
    assert.equal(retriedPush(fold(retriedAfter([{}])), '12-1', 1), 0);
  });

  it('takes the push a retry made for the one the remote refused', () => {
    const events = retriedAfter([{ rejected: true, effect: [keyOf('push'), refusedAs('first')] }]);
    const state = fold([
      ...events,
      eventBuilders['effect.applied']({ key: keyOf('push.again.1'), result: pushed }),
    ]);
    assert.deepEqual(recordedPushes(state, '12-1'), [pushed]);
    assert.equal(latestPush(state, '12-1')?.rejected, undefined);
  });

  it("stops on a later round's first refusal, though an earlier round's push was retried", () => {
    const worktree = (commit: string) => ({
      repo: 'acme/api',
      path: '/work/acme.api/12-1/implement',
      branch: 'foedrum/12-1/implement',
      commit,
    });
    const done = (summary: string) => ({ status: 'done', summary, assumptions: [] });
    const implemented: Event[] = [
      scheduled('12-1', 'implement', 1),
      ...step('12-1', 'implement', 1, done('Added'), worktree('b'.repeat(40))),
    ];
    // Round 1: refused, retried, pushed. Round 2: its first push is refused.
    const secondRound: Event[] = [
      eventBuilders['effect.applied']({ key: keyOf('push.again.1'), result: pushed }),
      ...step('12-1', 'open-pull-request', 2),
      scheduled('12-1', 'implement', 2, {
        from: 'open-pull-request',
        why: 'pull_request',
        pullRequest: 'https://github.com/acme/api/pull/9',
        head: tip,
      }),
      ...step('12-1', 'implement', 2, done('Fixed'), worktree('d'.repeat(40))),
      ...opening(3),
      eventBuilders['effect.applied']({ key: keyOf('push.2'), result: refusedAs('round two') }),
    ];
    const state = fold([
      ...retriedAfter(
        [{ rejected: true, effect: [keyOf('push'), refusedAs('round one')] }],
        implemented,
      ),
      ...secondRound,
    ]);
    const actions = pullRequestActions({
      brewery: 'acme/brewery',
      repositories: [{ repo: 'acme/api', base: 'main', push: unusedTarget }],
      host: unusedHost,
      orderTitle: async () => 'Add a --json flag',
      visibility: () => 'public',
    });
    const third = { ...action, attempt: 3 };
    assert.deepEqual(actions.due(state, third), []);
    const ending = actions.ending(state, third);
    assert.equal(ending.kind, 'blocked');
    const summary = ending.kind === 'blocked' ? ending.summary : '';
    assert.ok(summary.includes('round two'), summary);
    assert.ok(!summary.includes('round one'), summary);
    // A person's retry then pushes round 2 once more: the second retry of the batch.
    const finish = decide(state, { kind: 'finish', ...third, ending }, context);
    assert.equal(finish.kind, 'accepted', JSON.stringify(finish));
    const events = [
      ...retriedAfter(
        [{ rejected: true, effect: [keyOf('push'), refusedAs('round one')] }],
        implemented,
      ),
      ...secondRound,
      ...(finish.kind === 'accepted' ? finish.events : []),
    ];
    const retry = decide(fold(events), { kind: 'retry', batchId: '12-1', ...by }, context);
    assert.equal(retry.kind, 'accepted', JSON.stringify(retry));
    const next = fold([...events, ...(retry.kind === 'accepted' ? retry.events : [])]);
    assert.deepEqual(
      actions.due(next, { ...action, attempt: 4 }).map((key) => effectKey.encode(key)),
      [keyOf('push.2.again.2'), keyOf('pull_request')],
    );
  });

  it('says in `foedrum stuck` that retry pushes once more, only for a refused push', () => {
    const refused = stuckLines(
      {
        kind: 'blocked',
        stepId: 'open-pull-request',
        blockerKind: 'environment',
        summary: 'no',
        pushRejected: true,
      },
      ['retry', 'cancel'],
      '12',
    );
    assert.deepEqual(refused, [
      { command: 'foedrum retry 12', does: 'push the branch once more' },
      { command: 'foedrum cancel 12', does: 'end the batch' },
    ]);
    const plain = stuckLines(
      { kind: 'blocked', stepId: 'open-pull-request', blockerKind: 'environment', summary: 'no' },
      ['retry'],
      '12',
    );
    assert.deepEqual(plain, [
      { command: 'foedrum retry 12', does: 'give the step another attempt' },
    ]);
  });
});
