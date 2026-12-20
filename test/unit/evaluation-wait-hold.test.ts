// How an attempt's deadline is held while it waits for an evaluation issue, and what gives the time
// back: the driver on an action whose only effect is the wait, the fold's guard, and the two places
// that decide a wait is over. No process starts.

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { type DriverNotice, openDriver } from '../../src/engine/driver.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import {
  AwaitsEvaluation,
  changesKey,
  EvaluationOver,
  evaluateKey,
  waitKey,
} from '../../src/engine/evaluate-effects.ts';
import type { EvaluationHost } from '../../src/engine/evaluate-text.ts';
import { evaluationHost } from '../../src/engine/evaluation-host.ts';
import type { State } from '../../src/engine/fold.ts';
import { pullRequestActions } from '../../src/engine/pull-request-actions.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { brewingToOpen, OPENING_ACTION } from '../helpers/brewing-to-open.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { behave, fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';
import { fakeIssues } from '../helpers/fake-evaluation-issues.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { CORRECTNESS } from '../helpers/text-comparison.ts';

const START = new Date('2026-12-19T12:00:00.000Z');
const later = (minutes: number): Date => new Date(START.getTime() + minutes * 60_000);
const REVISION = 'refs/heads/foedrum/12-1/implement/1';

const closing: (() => void)[] = [];
afterEach(() => {
  for (const close of closing.splice(0).reverse()) close();
});

describe('a driver whose action waits for an evaluation issue', () => {
  const waiting = async () => {
    const store = openSqliteEventStore(':memory:');
    closing.push(() => store.close());
    const recipes = fakeRecipes({
      ale: fakeRecipe({
        steps: ['plan', 'open-pull-request'],
        actions: { 'open-pull-request': 'openPullRequest' },
        pullRequests: [],
      }),
    });
    const world = { now: START, wait: 'on' as 'on' | 'unkept' };
    const notices: DriverNotice[] = [];
    const driver = await openDriver({
      store,
      runner: fakeBrewerRunner({ plan: [behave.succeed()] }),
      recipes,
      clock: () => world.now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      report: (notice) => notices.push(notice),
      actions: {
        due: () => [waitKey('12-1', 'one')],
        target: {
          find: async () => undefined,
          apply: async () => {
            if (world.wait === 'on') throw new AwaitsEvaluation(30);
            throw new EvaluationOver(new Error('git could not write the commit'));
          },
        },
        ending: () => ({ kind: 'failed', retryable: false, reason: 'never' }),
      },
    });
    closing.push(() => driver.close());
    const log = createCommandLog({ store, recipes });
    log.issue({ kind: 'order', batchId: '12-1', order: { issue: 12 } }, START);
    const route = { kind: 'route', batchId: '12-1', recipe: 'ale', reason: 'label' } as const;
    log.issue({ ...route, source: 'label' }, START);
    const attempt = () => {
      const found = driver.state().batches.get('12-1')?.steps.get('open-pull-request');
      const each = found?.attempts.get(1);
      assert.ok(each?.phase === 'started', JSON.stringify(each));
      return each;
    };
    const hold = (stepId: string) =>
      log.issue(
        { kind: 'evaluation_wait', batchId: '12-1', stepId, attempt: 1, waiting: true },
        world.now,
      );
    return { driver, world, notices, attempt, hold, log, store };
  };

  it('keeps when the wait began and the deadline, however often it is told of it', async () => {
    const { driver, world, attempt, hold } = await waiting();
    await driver.tick();
    assert.equal(attempt().waitingSince, START.toISOString());
    const { deadlineAt } = attempt();
    world.now = later(30);
    assert.equal(hold('open-pull-request').kind, 'accepted');
    assert.equal(attempt().waitingSince, START.toISOString());
    assert.equal(attempt().deadlineAt, deadlineAt);
  });

  it('gives the time back and says a failed effect when the wait is over but the text cannot go back', async () => {
    const { driver, world, notices, attempt } = await waiting();
    await driver.tick();
    const { deadlineAt } = attempt();
    world.now = later(60);
    world.wait = 'unkept';
    await driver.tick();
    assert.equal(attempt().waitingSince, undefined);
    assert.equal(Date.parse(attempt().deadlineAt), Date.parse(deadlineAt) + 60 * 60_000);
    assert.equal(driver.evaluationAwaited('12-1'), undefined);
    const failed = notices.filter((notice) => notice.kind === 'effect_failed');
    assert.equal(failed.length, 1, JSON.stringify(notices));
  });

  it('leaves a held deadline alone while another driver holds the batch', async () => {
    const { driver, world, notices, attempt, log, store } = await waiting();
    await driver.tick();
    const { deadlineAt } = attempt();
    // Another driver has the batch and applied the wait's effect; the time is its to give back.
    store.withTransaction((tx) =>
      tx.putBatchLease({ batchId: '12-1', owner: 'other', expiresAt: later(10) }),
    );
    const applied = eventBuilders['effect.applied']({
      key: effectKey.encode(waitKey('12-1', 'one')),
      result: null,
    });
    assert.equal(log.issue({ kind: 'record', event: applied }, world.now).kind, 'accepted');
    world.now = later(5);
    await driver.applyEffects();
    assert.ok(
      notices.some((notice) => notice.kind === 'batch_lost'),
      JSON.stringify(notices),
    );
    assert.equal(attempt().waitingSince, START.toISOString());
    assert.equal(attempt().deadlineAt, deadlineAt);
  });

  it('refuses to hold the deadline of an attempt that has not started', async () => {
    const { hold } = await waiting();
    const decision = hold('plan');
    assert.ok(decision.kind === 'refused', JSON.stringify(decision));
    assert.match(decision.reason, /has not started/);
  });
});

describe('the fold on a new deadline for a started attempt', () => {
  it('refuses one that neither begins nor ends a wait', () => {
    const moved = eventBuilders['step.rescheduled']({
      batchId: '12-1',
      stepId: 'open-pull-request',
    });
    assert.throws(() => brewingToOpen(moved), /is not waiting to start/);
  });

  it('refuses one that begins a wait on a finished attempt', () => {
    const moved = eventBuilders['step.rescheduled']({
      batchId: '12-1',
      stepId: 'implement',
      waitingSince: START.toISOString(),
    });
    assert.throws(() => brewingToOpen(moved), /is not waiting to start/);
  });

  it('refuses one that begins a wait on an abandoned attempt', () => {
    const stuck = eventBuilders['batch.stuck']({
      batchId: '12-1',
      reason: {
        kind: 'deadline_passed',
        stepId: 'open-pull-request',
        deadlineAt: START.toISOString(),
      },
    });
    const moved = eventBuilders['step.rescheduled']({
      batchId: '12-1',
      stepId: 'open-pull-request',
      waitingSince: START.toISOString(),
    });
    assert.throws(() => brewingToOpen(stuck, moved), /is not waiting to start/);
  });
});

const repositories = [{ repo: 'acme/api', base: 'main', push: fakeBranchPush() }];

const hostOver = (state: State, restore: (paths: readonly string[]) => void) =>
  evaluationHost({
    state: () => state,
    repositories,
    brewery: 'acme/brewery',
    issues: fakeIssues().issues,
    log: { issue: () => assert.fail('nothing is ranked') },
    blockers: async () => [{ repo: 'acme/brewery', number: 31, state: 'open' }],
    restore: async (_repo, _revision, _base, paths) => restore(paths),
    now: () => START,
  });

const ordered = eventBuilders['batch.ordered']({ batchId: '31-1', order: { issue: 31 } });

describe('whether an evaluation ended without a merge', () => {
  const open = (...events: Event[]) =>
    hostOver(brewingToOpen(...events), () => {}).open('12-1', 31);

  it('still waits on an evaluation batch on tap with no pull request', async () => {
    const onTap = eventBuilders['batch.on_tap']({ batchId: '31-1', pullRequests: [] });
    assert.equal(await open(ordered, onTap), true);
  });

  it('still waits on an evaluation batch with one pull request merged and another closed', async () => {
    const merged = 'https://github.com/acme/api/pull/10';
    const closed = 'https://github.com/acme/web/pull/11';
    const onTap = eventBuilders['batch.on_tap']({
      batchId: '31-1',
      pullRequests: [merged, closed],
    });
    const ended = (pullRequest: string, state: 'merged' | 'closed') =>
      eventBuilders['pull_request.ended']({ batchId: '31-1', pullRequest, state });
    const answer = await open(ordered, onTap, ended(merged, 'merged'), ended(closed, 'closed'));
    assert.equal(answer, true);
  });

  it('brings back the files the handover named, a deleted one among them', async () => {
    const restored: (readonly string[])[] = [];
    const scanned = eventBuilders['effect.applied']({
      key: effectKey.encode(changesKey('12-1', REVISION)),
      result: { since: 'd'.repeat(40), commit: 'a'.repeat(40), files: [CORRECTNESS] },
    });
    const cancelled = eventBuilders['batch.cancelled']({ batchId: '31-1' });
    const state = brewingToOpen(scanned, ordered, cancelled);
    const answer = await hostOver(state, (paths) => restored.push(paths)).open('12-1', 31);
    assert.ok(typeof answer === 'function');
    await answer([CORRECTNESS]);
    assert.deepEqual(restored, [[CORRECTNESS]]);
  });
});

describe('the wait effect whose text cannot go back', () => {
  it('fails as a wait that is over, with what failed as its cause', async () => {
    const failure = new Error('git could not write the commit');
    const evaluation: EvaluationHost = {
      run: async () => assert.fail('the text was handed over already'),
      open: async () => async () => {
        throw failure;
      },
    };
    const actions = pullRequestActions({
      brewery: 'acme/brewery',
      repositories,
      host: {
        find: async () => [],
        open: async () => assert.fail('nothing is opened'),
        body: async () => '',
        update: async () => {},
      },
      orderTitle: async () => 'Improve the lens',
      visibility: () => 'public',
      evaluation,
    });
    const applied = (key: ReturnType<typeof waitKey>, result: unknown): Event =>
      eventBuilders['effect.applied']({ key: effectKey.encode(key), result });
    const events = [
      applied(changesKey('12-1', REVISION), {
        since: 'd'.repeat(40),
        commit: 'a'.repeat(40),
        files: [CORRECTNESS, 'src/engine/route.ts'],
      }),
      applied(evaluateKey('12-1', REVISION), { issue: 31 }),
    ];
    const stopped = actions.ending(brewingToOpen(...events.slice(0, 1)), OPENING_ACTION);
    assert.ok(stopped.kind === 'needs_input', JSON.stringify(stopped));
    const [evaluate, wait] = stopped.questions;
    const answered = eventBuilders['input.received']({
      batchId: '12-1',
      stepId: 'open-pull-request',
      answers: [
        { q: evaluate?.q ?? '', answer: 'evaluate' },
        { q: wait?.q ?? '', answer: 'yes' },
      ],
    });
    const [key] = actions.due(brewingToOpen(...events, answered), OPENING_ACTION);
    assert.ok(key !== undefined);
    await assert.rejects(
      actions.target.apply(effectKey.encode(key)),
      (error) =>
        error instanceof EvaluationOver &&
        error.cause === failure &&
        /could not write/.test(error.message),
    );
  });
});
