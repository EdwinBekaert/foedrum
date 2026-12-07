// The end of a split order (ADR 0293): the order's status comment rolls up its sub-orders, says
// when every one merged or which keep it open, and the order's Brewery issue closes with a comment
// once all merged, through the ledger. Recorded events, a fake comments host and a fake GitHub, no
// network.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatOrderStatus, statusRow } from '../../src/cli/status.ts';
import { breweryCloseEffects, closeStillDue } from '../../src/engine/brewery-closes.ts';
import { effectMarker } from '../../src/engine/claim-effects.ts';
import type { DriverEffects } from '../../src/engine/driver.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold, type State } from '../../src/engine/fold.ts';
import { pullRequestKey } from '../../src/engine/pull-request.ts';
import { type StatusComments, statusEffects } from '../../src/engine/status-comment.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { PlannedSubOrder } from '../../src/schemas/plan.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeGitHub } from '../helpers/fake-github.ts';
import { fakeRecipes } from '../helpers/fake-recipes.ts';
import { subOrderMerged } from '../helpers/sub-order-merged.ts';

const brewery = 'alice/brewery';
const lib = 'acme/lib';
const web = 'acme/web';
const libPull = 'https://github.com/acme/lib/pull/8';
const webPull = 'https://github.com/acme/web/pull/31';
const libRelease = 'https://github.com/acme/lib/releases/tag/v1.4.0';
const routeBy = '2026-11-01T13:00:00.000Z';

const entry = (id: string, repo: string, more: Partial<PlannedSubOrder> = {}): PlannedSubOrder => ({
  id,
  title: `Build ${id}`,
  repo,
  size: { lines: 200, mechanism: 'one module' },
  doneWhen: 'its test passes',
  touches: [{ path: 'src/index.ts' }],
  dependencies: [],
  recipe: 'tdd',
  why: 'a test can pin it',
  ready: true,
  ...more,
});

const opened = (batchId: string, url: string): Event[] => [
  eventBuilders['effect.applied']({ key: effectKey.encode(pullRequestKey(batchId)), result: url }),
  eventBuilders['batch.on_tap']({ batchId, pullRequests: [url] }),
];
const released = eventBuilders['release.observed']({
  repo: lib,
  package: '@acme/lib',
  version: 'v1.4.0',
  url: libRelease,
});

/**
 * Order #1, planned by batch 1-1 and split into #2 in acme/lib and #3 in acme/web, which waits for
 * a release of acme/lib, and the sub-orders `more` adds; on tap with no pull request of its own.
 */
const split = (more: { issue: number; entry: PlannedSubOrder }[] = []): Event[] => {
  const entries = [
    { issue: 2, entry: entry('lib', lib) },
    {
      issue: 3,
      entry: entry('web', web, { dependencies: [{ on: 'lib', kind: 'release' }] }),
    },
    ...more,
  ];
  const output = JSON.parse(
    JSON.stringify({
      status: 'done',
      summary: 'A plan',
      assumptions: [],
      subOrders: entries.map(({ entry }) => entry),
    }),
  );
  return [
    eventBuilders['batch.ordered']({ batchId: '1-1', order: { issue: 1 }, routeBy }),
    recipeChosenBy.label({ batchId: '1-1', recipe: 'mash', reason: 'label' }),
    eventBuilders['step.scheduled']({
      batchId: '1-1',
      stepId: 'plan',
      attempt: 1,
      deadlineAt: routeBy,
    }),
    eventBuilders['step.started']({
      at: '2026-10-15T12:00:00.000Z',
      batchId: '1-1',
      stepId: 'plan',
      attempt: 1,
      worktree: {
        repo: brewery,
        path: '/work/plan-1',
        branch: 'foedrum/1-1/plan/1',
        commit: 'c'.repeat(40),
      },
    }),
    eventBuilders['step.finished']({
      at: '2026-10-15T12:00:00.000Z',
      batchId: '1-1',
      stepId: 'plan',
      attempt: 1,
      outcome: { kind: 'succeeded', output },
    }),
    eventBuilders['order.decomposed']({
      batchId: '1-1',
      subOrders: entries.map(({ issue, entry: { id, repo } }) => ({ issue, repo, entry: id })),
      dependencies: [{ subOrder: 3, blockedBy: 2, kind: 'release' }],
      plan: { stepId: 'plan', attempt: 1 },
    }),
    eventBuilders['batch.on_tap']({ batchId: '1-1', pullRequests: [] }),
  ];
};

/** #2 merged and acme/lib released after it; #3 ordered and brewing. */
const libReleased: Event[] = [
  eventBuilders['batch.ordered']({
    batchId: '2-1',
    order: { issue: 2 },
    parentBatchId: '1-1',
    routeBy,
  }),
  ...opened('2-1', libPull),
  eventBuilders['pull_request.ended']({ batchId: '2-1', pullRequest: libPull, state: 'merged' }),
  released,
  eventBuilders['batch.ordered']({
    batchId: '3-1',
    order: { issue: 3 },
    parentBatchId: '1-1',
    routeBy,
  }),
  eventBuilders['step.scheduled']({
    batchId: '3-1',
    stepId: 'build',
    attempt: 1,
    deadlineAt: routeBy,
  }),
];
/** Both sub-orders merged. */
const bothMerged: Event[] = [
  ...libReleased,
  ...opened('3-1', webPull),
  eventBuilders['pull_request.ended']({ batchId: '3-1', pullRequest: webPull, state: 'merged' }),
];

/** The lines of the status comment the order's batch 1-1 gets for `state`, naming `login` as gh's. */
const statusLines = async (state: State, login?: string): Promise<string[]> => {
  const created: string[] = [];
  const comments: StatusComments = {
    find: async () => undefined,
    read: async () => undefined,
    create: async (_repo, _issue, body) => {
      created.push(body);
      return created.length;
    },
    edit: async () => 'gone',
  };
  const status = statusEffects({
    brewery,
    comments,
    recipes: fakeRecipes({}),
    clock: () => new Date('2026-11-01T12:00:00.000Z'),
    ...(login === undefined ? {} : { login }),
  });
  const [key] = status.due(state, '1-1');
  assert.ok(key !== undefined, 'a status revision is due');
  await status.target.apply(effectKey.encode(key));
  return (created[0] ?? '').split('\n');
};

/** Each effect `effects` has due for `batchId`, found first, applied when it is not found. */
const settle = async (effects: DriverEffects, state: State, batchId: string) => {
  const results: unknown[] = [];
  for (const key of effects.due(state, batchId)) {
    const text = effectKey.encode(key);
    const found = await effects.target.find(text);
    results.push(found === undefined ? await effects.target.apply(text) : found.result);
  }
  return results;
};

describe('the end of a split order (ADR 0293)', () => {
  it("rolls up a merged sub-order's release with its tag as recorded", async () => {
    const lines = await statusLines(fold([...split(), ...libReleased]));
    assert.ok(
      lines.includes(`- #2 in acme/lib: <${libPull}>, merged, released as v1.4.0 <${libRelease}>`),
      lines.join('\n'),
    );
  });

  it('rolls up a sub-order with no pull request by its lane', async () => {
    const lines = await statusLines(fold([...split(), ...libReleased]));
    assert.ok(lines.includes('- #3 in acme/web: ready, no pull request yet'), lines.join('\n'));
    assert.ok(!lines.some((line) => line.startsWith('🍻 **Done**')), lines.join('\n'));
    assert.ok(!lines.some((line) => line.startsWith('Keeps the order open')), lines.join('\n'));
  });

  it('rolls up a sub-order whose step has started as running (ADR 0385): regression test', async () => {
    const started = eventBuilders['step.started']({
      at: '2026-10-15T12:00:00.000Z',
      batchId: '3-1',
      stepId: 'build',
      attempt: 1,
    });
    const lines = await statusLines(fold([...split(), ...libReleased, started]));
    assert.ok(lines.includes('- #3 in acme/web: running, no pull request yet'), lines.join('\n'));
  });

  it("closes the order's issue with a comment once its last sub-order's pull request merges", async () => {
    const github = fakeGitHub();
    const closes = breweryCloseEffects({ marks: github.marks('alice'), brewery, login: 'alice' });
    assert.deepEqual(await settle(closes, fold([...split(), ...libReleased]), '1-1'), []);
    const state = fold([...split(), ...bothMerged]);
    const lines = await statusLines(state);
    assert.ok(lines.includes('🍻 **Done**: every sub-order merged'), lines.join('\n'));
    await settle(closes, state, '1-1');
    const order = github.issue(brewery, 1);
    assert.equal(order.state, 'closed');
    assert.equal(order.comments.length, 1);
    assert.match(
      order.comments[0]?.body ?? '',
      /^Every sub-order merged: acme\/lib#8, acme\/web#31\. Foedrum closes this order\.\n\n/,
    );
  });

  it('keeps the order open and names a sub-order whose batch a person cancelled', async () => {
    const more = [{ issue: 4, entry: entry('cli', 'acme/cli') }];
    const state = fold([
      ...split(more),
      ...bothMerged,
      eventBuilders['batch.ordered']({
        batchId: '4-1',
        order: { issue: 4 },
        parentBatchId: '1-1',
        routeBy,
      }),
      eventBuilders['batch.cancelled']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: '4-1',
        by: 'ann',
        via: 'terminal',
      }),
    ]);
    const lines = await statusLines(state);
    assert.ok(lines.includes('- #4 in acme/cli: done, no pull request yet'), lines.join('\n'));
    assert.ok(lines.includes('Keeps the order open: #4 (cancelled)'), lines.join('\n'));
    assert.ok(!lines.some((line) => line.startsWith('🍻 **Done**')), lines.join('\n'));
    const github = fakeGitHub();
    await settle(
      breweryCloseEffects({ marks: github.marks('alice'), brewery, login: 'alice' }),
      state,
      '1-1',
    );
    assert.equal(github.issue(brewery, 1).state, undefined);
    assert.equal(github.issue(brewery, 1).comments.length, 0);
  });

  it('shows an order a cancelled sub-order keeps open as waiting for you, in its comment and foedrum status (ADR 0385): regression test', async () => {
    const more = [{ issue: 4, entry: entry('cli', 'acme/cli') }];
    const state = fold([
      ...split(more),
      ...bothMerged,
      eventBuilders['batch.ordered']({
        batchId: '4-1',
        order: { issue: 4 },
        parentBatchId: '1-1',
        routeBy,
      }),
      eventBuilders['batch.cancelled']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: '4-1',
        by: 'ann',
        via: 'terminal',
      }),
    ]);
    const lines = await statusLines(state);
    assert.ok(
      lines.includes('🔔 **Waiting for you**: see to what keeps the order open'),
      lines.join('\n'),
    );
    const order = state.batches.get('1-1') ?? assert.fail('no batch 1-1');
    assert.deepEqual(statusRow(state, order).slice(2), [
      'waiting for you',
      'see to what keeps the order open (#4)',
    ]);
  });

  it('shows an order whose sub-orders all merged as done in foedrum status (ADR 0385): regression test', () => {
    const state = fold([...split(), ...bothMerged]);
    const order = state.batches.get('1-1') ?? assert.fail('no batch 1-1');
    assert.deepEqual(statusRow(state, order).slice(2), ['done', 'every sub-order merged']);
  });

  describe("a claimed order's end (ADR 0144, ADR 0293)", () => {
    /**
     * `split`, but batch 1-1 brews the claimed acme/web#1, whose order is the Brewery issue 100: the
     * sub-orders are #2, #3 and the ones `more` adds.
     */
    const claimedSplit = (more: { issue: number; entry: PlannedSubOrder }[] = []): Event[] => {
      const [, ...planned] = split(more);
      return [
        eventBuilders['batch.ordered']({ batchId: '1-1', order: { issue: 1, repo: web }, routeBy }),
        eventBuilders['effect.applied']({
          key: effectKey.encode({ batchId: '1-1', effect: 'order.issue' }),
          result: 100,
        }),
        ...planned,
      ];
    };
    const cancelledSub: Event[] = [
      eventBuilders['batch.ordered']({
        batchId: '4-1',
        order: { issue: 4 },
        parentBatchId: '1-1',
        routeBy,
      }),
      eventBuilders['batch.cancelled']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: '4-1',
        by: 'ann',
        via: 'terminal',
      }),
    ];
    const more = [{ issue: 4, entry: entry('cli', 'acme/cli') }];

    it('rolls up the sub-orders of the claimed order in its status comment, which says when every one merged', async () => {
      const lines = await statusLines(fold([...claimedSplit(), ...bothMerged]));
      assert.ok(
        lines.includes(
          `- #2 in acme/lib: <${libPull}>, merged, released as v1.4.0 <${libRelease}>`,
        ),
        lines.join('\n'),
      );
      assert.ok(lines.includes('🍻 **Done**: every sub-order merged'), lines.join('\n'));
    });

    it('has none of the Done line while a sub-order is not merged', async () => {
      const lines = await statusLines(fold([...claimedSplit(), ...libReleased]));
      assert.ok(lines.includes('- #3 in acme/web: ready, no pull request yet'), lines.join('\n'));
      assert.ok(!lines.some((line) => line.startsWith('🍻 **Done**')), lines.join('\n'));
    });

    it('keeps the claimed order open and names a sub-order whose batch a person cancelled', async () => {
      const state = fold([...claimedSplit(more), ...bothMerged, ...cancelledSub]);
      const lines = await statusLines(state);
      assert.ok(lines.includes('Keeps the order open: #4 (cancelled)'), lines.join('\n'));
      assert.ok(!lines.some((line) => line.startsWith('🍻 **Done**')), lines.join('\n'));
    });

    it('shows the claimed order whose sub-orders all merged as done in foedrum status', () => {
      const state = fold([...claimedSplit(), ...bothMerged]);
      const order = state.batches.get('1-1') ?? assert.fail('no batch 1-1');
      assert.deepEqual(statusRow(state, order).slice(2), ['done', 'every sub-order merged']);
    });

    it('shows the claimed order a cancelled sub-order keeps open as waiting for you in foedrum status', () => {
      const state = fold([...claimedSplit(more), ...bothMerged, ...cancelledSub]);
      const order = state.batches.get('1-1') ?? assert.fail('no batch 1-1');
      assert.deepEqual(statusRow(state, order).slice(2), [
        'waiting for you',
        'see to what keeps the order open (#4)',
      ]);
    });
  });

  it("shows a Stuck sub-order's row as waiting for you (ADR 0385): regression test", async () => {
    const state = fold([
      ...split(),
      ...libReleased,
      eventBuilders['batch.stuck']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: '3-1',
        reason: { kind: 'routing', deadlineAt: routeBy },
        options: ['retry', 'cancel'],
        remindAt: routeBy,
      }),
    ]);
    const lines = await statusLines(state);
    assert.ok(
      lines.includes('- #3 in acme/web: waiting for you, no pull request yet'),
      lines.join('\n'),
    );
  });

  it('shows an order whose sub-orders still brew as running in foedrum status, with their numbers (ADR 0385): regression test', () => {
    const state = fold([...split(), ...libReleased]);
    const order = state.batches.get('1-1') ?? assert.fail('no batch 1-1');
    assert.deepEqual(statusRow(state, order).slice(2), ['running', 'the sub-orders brew (#2, #3)']);
  });

  it('keeps the order open and names a sub-order whose plan entry needs refinement', async () => {
    const more = [
      { issue: 4, entry: entry('docs', 'acme/docs', { ready: false, refinement: 'which pages' }) },
    ];
    const state = fold([...split(more), ...bothMerged]);
    const lines = await statusLines(state);
    assert.ok(lines.includes('- #4 in acme/docs: needs refinement'), lines.join('\n'));
    assert.ok(lines.includes('Keeps the order open: #4 (needs refinement)'), lines.join('\n'));
    const github = fakeGitHub();
    await settle(
      breweryCloseEffects({ marks: github.marks('alice'), brewery, login: 'alice' }),
      state,
      '1-1',
    );
    assert.equal(github.issue(brewery, 1).state, undefined);
  });

  it('keeps the order open and names a sub-order whose pull request closed without merging', async () => {
    const state = fold([
      ...split(),
      ...libReleased,
      ...opened('3-1', webPull),
      eventBuilders['pull_request.ended']({
        batchId: '3-1',
        pullRequest: webPull,
        state: 'closed',
      }),
    ]);
    const lines = await statusLines(state);
    assert.ok(
      lines.includes('Keeps the order open: #3 (closed without merging)'),
      lines.join('\n'),
    );
    const github = fakeGitHub();
    await settle(
      breweryCloseEffects({ marks: github.marks('alice'), brewery, login: 'alice' }),
      state,
      '1-1',
    );
    assert.equal(github.issue(brewery, 1).state, undefined);
  });

  it('lets a sub-order a later breakdown dropped no longer keep the order open', async () => {
    const three = split([{ issue: 4, entry: entry('cli', 'acme/cli') }]);
    const decomposed = three.find((event) => event.type === 'order.decomposed');
    assert.ok(decomposed?.type === 'order.decomposed');
    // The later breakdown keeps #2 and #3 and leaves #4, which never got a batch, out.
    const again: Event = {
      ...decomposed,
      subOrders: decomposed.subOrders.filter(({ issue }) => issue !== 4),
    };
    const state = fold([...three, again, ...bothMerged]);
    const lines = await statusLines(state);
    assert.ok(lines.includes('🍻 **Done**: every sub-order merged'), lines.join('\n'));
    assert.ok(!lines.some((line) => line.includes('#4')), lines.join('\n'));
    const github = fakeGitHub();
    await settle(
      breweryCloseEffects({ marks: github.marks('alice'), brewery, login: 'alice' }),
      state,
      '1-1',
    );
    assert.equal(github.issue(brewery, 1).state, 'closed');
  });

  it("finds the order's close a run applied and was killed before it recorded, and repeats neither", async () => {
    const github = fakeGitHub();
    const key = effectKey.encode({ batchId: '1-1', effect: 'close.comment' });
    const order = github.issue(brewery, 1);
    order.comments.push({
      author: 'alice',
      body: `Every sub-order merged\n\n${effectMarker(key)}`,
    });
    order.state = 'closed';
    const closes = breweryCloseEffects({ marks: github.marks('alice'), brewery, login: 'alice' });
    const results = await settle(closes, fold([...split(), ...bothMerged]), '1-1');
    assert.deepEqual(results, [1, null]);
    assert.equal(order.comments.length, 1);
    assert.equal(github.calls.get('comment'), undefined);
    assert.equal(github.calls.get('setIssueState'), undefined);
  });

  it("says a split order's own batch has no pull request of its own, not that nothing is built", async () => {
    const lines = await statusLines(fold([...split(), ...bothMerged]));
    assert.ok(
      lines.includes("No pull request of its own: its sub-orders' are listed above."),
      lines.join('\n'),
    );
    assert.ok(
      !lines.some((line) => line.includes('nothing is built from it yet')),
      lines.join('\n'),
    );
  });

  it('names no sub-order brewing again after its pull request closed without merging (regression test)', async () => {
    const state = fold([
      ...split(),
      ...libReleased,
      ...opened('3-1', webPull),
      eventBuilders['pull_request.ended']({
        batchId: '3-1',
        pullRequest: webPull,
        state: 'closed',
      }),
      eventBuilders['batch.ordered']({
        batchId: '3-2',
        order: { issue: 3 },
        parentBatchId: '1-1',
        routeBy,
      }),
      eventBuilders['step.scheduled']({
        batchId: '3-2',
        stepId: 'build',
        attempt: 1,
        deadlineAt: routeBy,
      }),
    ]);
    const lines = await statusLines(state);
    assert.ok(
      lines.includes(`- #3 in acme/web: <${webPull}>, closed without merging`),
      lines.join('\n'),
    );
    assert.ok(!lines.some((line) => line.startsWith('Keeps the order open')), lines.join('\n'));
    const github = fakeGitHub();
    await settle(
      breweryCloseEffects({ marks: github.marks('alice'), brewery, login: 'alice' }),
      state,
      '1-1',
    );
    assert.equal(github.issue(brewery, 1).state, undefined);
  });

  it('names no sub-order that waits with no batch for its blocker, whose plan entry is ready (regression test)', async () => {
    const state = fold([
      ...split(),
      eventBuilders['batch.ordered']({
        batchId: '2-1',
        order: { issue: 2 },
        parentBatchId: '1-1',
        routeBy,
      }),
      ...opened('2-1', libPull),
      eventBuilders['pull_request.ended']({
        batchId: '2-1',
        pullRequest: libPull,
        state: 'merged',
      }),
    ]);
    const lines = await statusLines(state);
    assert.ok(lines.includes('- #3 in acme/web: not ordered yet'), lines.join('\n'));
    assert.ok(!lines.some((line) => line.startsWith('Keeps the order open')), lines.join('\n'));
  });

  it('names only the waiting sub-order whose own plan entry is not ready (regression test)', async () => {
    const more = [
      { issue: 4, entry: entry('docs', 'acme/docs', { ready: false, refinement: 'which pages' }) },
    ];
    const state = fold([
      ...split(more),
      eventBuilders['batch.ordered']({
        batchId: '2-1',
        order: { issue: 2 },
        parentBatchId: '1-1',
        routeBy,
      }),
      ...opened('2-1', libPull),
      eventBuilders['pull_request.ended']({
        batchId: '2-1',
        pullRequest: libPull,
        state: 'merged',
      }),
    ]);
    const lines = await statusLines(state);
    assert.ok(lines.includes('- #3 in acme/web: not ordered yet'), lines.join('\n'));
    assert.ok(lines.includes('Keeps the order open: #4 (needs refinement)'), lines.join('\n'));
  });

  it("rolls up a sub-order ordered again by its latest batch's lane", async () => {
    const more = [{ issue: 4, entry: entry('cli', 'acme/cli') }];
    const state = fold([
      ...split(more),
      ...bothMerged,
      eventBuilders['batch.ordered']({
        batchId: '4-1',
        order: { issue: 4 },
        parentBatchId: '1-1',
        routeBy,
      }),
      eventBuilders['batch.cancelled']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: '4-1',
        by: 'ann',
        via: 'terminal',
      }),
      eventBuilders['batch.ordered']({
        batchId: '4-2',
        order: { issue: 4 },
        parentBatchId: '1-1',
        routeBy,
      }),
      eventBuilders['step.scheduled']({
        batchId: '4-2',
        stepId: 'build',
        attempt: 1,
        deadlineAt: routeBy,
      }),
    ]);
    const lines = await statusLines(state);
    assert.ok(lines.includes('- #4 in acme/cli: ready, no pull request yet'), lines.join('\n'));
    assert.ok(!lines.some((line) => line.startsWith('Keeps the order open')), lines.join('\n'));
  });

  it("leaves the order's issue open when a person cancelled the order's own batch (regression test)", async () => {
    const state = fold([
      ...split(),
      ...bothMerged,
      eventBuilders['batch.cancelled']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: '1-1',
        by: 'ann',
        via: 'terminal',
      }),
    ]);
    const github = fakeGitHub();
    assert.deepEqual(
      await settle(
        breweryCloseEffects({ marks: github.marks('alice'), brewery, login: 'alice' }),
        state,
        '1-1',
      ),
      [],
    );
    assert.equal(github.issue(brewery, 1).state, undefined);
    assert.equal(github.issue(brewery, 1).comments.length, 0);
  });

  it('closes an order that was never split as before (regression test)', async () => {
    const github = fakeGitHub();
    const state = fold([
      eventBuilders['batch.ordered']({ batchId: '5-1', order: { issue: 5 }, routeBy }),
      ...opened('5-1', webPull),
      eventBuilders['pull_request.ended']({
        batchId: '5-1',
        pullRequest: webPull,
        state: 'merged',
      }),
    ]);
    await settle(
      breweryCloseEffects({ marks: github.marks('alice'), brewery, login: 'alice' }),
      state,
      '5-1',
    );
    assert.equal(github.issue(brewery, 5).state, 'closed');
    assert.match(github.issue(brewery, 5).comments[0]?.body ?? '', /^Merged as acme\/web#31; /);
  });

  it("closes a sub-order's own issue once its pull request merged, as before (regression test)", async () => {
    const github = fakeGitHub();
    const state = fold([...split(), ...libReleased]);
    await settle(
      breweryCloseEffects({ marks: github.marks('alice'), brewery, login: 'alice' }),
      state,
      '2-1',
    );
    assert.equal(github.issue(brewery, 2).state, 'closed');
    assert.match(github.issue(brewery, 2).comments[0]?.body ?? '', /^Merged as acme\/lib#8; /);
  });
});

// `foedrum merged`: #2's work merged in a pull request no batch of it opened, after its
// one batch was cancelled.
describe('a sub-order a person recorded merged (ADR 1496)', () => {
  const byHand = 'https://github.com/acme/lib/pull/9';
  const cancelled: Event[] = [
    eventBuilders['batch.ordered']({
      batchId: '2-1',
      order: { issue: 2 },
      parentBatchId: '1-1',
      routeBy,
    }),
    eventBuilders['batch.cancelled']({ batchId: '2-1', by: 'ada', via: 'terminal', at: routeBy }),
  ];
  const recorded = [...cancelled, subOrderMerged(2, byHand, '1-1')];
  // The terminal recorded `ada`; public text names the login gh uses, `alice`.
  const comment = `Merged as acme/lib#9, recorded by alice via terminal; Foedrum closes this issue.`;

  it('rolls it up as merged by hand, naming the login, never the terminal user name (ADR 0509)', async () => {
    const lines = await statusLines(fold([...split(), ...recorded]));
    // The status comment here is given no login: it says "a person".
    assert.ok(
      lines.includes(`- #2 in acme/lib: <${byHand}>, merged by hand (a person via terminal)`),
      lines.join('\n'),
    );
    assert.ok(!lines.some((line) => line.includes('ada')), lines.join('\n'));
  });

  it('no longer names it as what keeps the order open', async () => {
    const before = await statusLines(fold([...split(), ...cancelled]));
    assert.ok(before.includes('Keeps the order open: #2 (cancelled)'), before.join('\n'));
    const after = await statusLines(fold([...split(), ...recorded]));
    assert.ok(
      after.some((line) => line.includes('merged by hand')),
      after.join('\n'),
    );
    assert.ok(!after.some((line) => line.startsWith('Keeps the order open')), after.join('\n'));
  });

  it('closes the order once the rest merged, naming the pull request recorded', async () => {
    const state = fold([
      ...split(),
      ...recorded,
      { ...released, version: 'v1.5.0' },
      eventBuilders['batch.ordered']({
        batchId: '3-1',
        order: { issue: 3 },
        parentBatchId: '1-1',
        routeBy,
      }),
      ...opened('3-1', webPull),
      eventBuilders['pull_request.ended']({
        batchId: '3-1',
        pullRequest: webPull,
        state: 'merged',
      }),
    ]);
    const github = fakeGitHub();
    await settle(
      breweryCloseEffects({ marks: github.marks('alice'), brewery, login: 'alice' }),
      state,
      '1-1',
    );
    assert.equal(github.issue(brewery, 1).state, 'closed');
    assert.match(
      github.issue(brewery, 1).comments.at(-1)?.body ?? '',
      /^Every sub-order merged: acme\/lib#9, acme\/web#31\. /,
    );
  });

  it("closes the sub-order's Brewery issue with a comment that says who recorded the merge", async () => {
    const state = fold([...split(), ...recorded]);
    const effects = breweryCloseEffects({
      marks: fakeGitHub().marks('alice'),
      brewery,
      login: 'alice',
    });
    assert.deepEqual(
      effects.due(state, '1-1').map(({ effect }) => effect),
      ['merged.2.comment', 'merged.2.issue'],
    );
    const github = fakeGitHub();
    const results = await settle(
      breweryCloseEffects({ marks: github.marks('alice'), brewery, login: 'alice' }),
      state,
      '1-1',
    );
    assert.deepEqual(results, [1, null]);
    assert.equal(github.issue(brewery, 2).state, 'closed');
    const [said] = github.issue(brewery, 2).comments;
    assert.match(said?.body ?? '', new RegExp(`^${comment.replace(/[.#]/g, '\\$&')}`));
    const key = effectKey.encode({ batchId: '1-1', effect: 'merged.2.comment' });
    assert.ok(said?.body.includes(effectMarker(key)), 'the comment carries its key');
  });

  it('says "a person" recorded the merge where it knows no login (ADR 0509)', async () => {
    const github = fakeGitHub();
    const closes = breweryCloseEffects({ marks: github.marks('alice'), brewery, login: undefined });
    await settle(closes, fold([...split(), ...recorded]), '1-1');
    assert.match(
      github.issue(brewery, 2).comments[0]?.body ?? '',
      /^Merged as acme\/lib#9, recorded by a person via terminal; /,
    );
  });

  it("says the order's batch has a close still due while a sub-order's close by hand is not applied", () => {
    const merged = [
      ...split(),
      ...recorded,
      { ...released, version: 'v1.5.0' },
      eventBuilders['batch.ordered']({
        batchId: '3-1',
        order: { issue: 3 },
        parentBatchId: '1-1',
        routeBy,
      }),
      ...opened('3-1', webPull),
      eventBuilders['pull_request.ended']({
        batchId: '3-1',
        pullRequest: webPull,
        state: 'merged',
      }),
    ];
    const applied = (...effects: string[]): Event[] =>
      effects.map((effect) =>
        eventBuilders['effect.applied']({
          key: effectKey.encode({ batchId: '1-1', effect }),
          result: null,
        }),
      );
    // The order's own close went out; its sub-order's did not.
    const orderClosed = fold([...merged, ...applied('close.comment', 'close.issue')]);
    const batch = (state: State) => state.batches.get('1-1') ?? assert.fail('no batch 1-1');
    assert.equal(closeStillDue(orderClosed, batch(orderClosed)), true);
    const allClosed = fold([
      ...merged,
      ...applied('close.comment', 'close.issue', 'merged.2.comment', 'merged.2.issue'),
    ]);
    assert.equal(closeStillDue(allClosed, batch(allClosed)), false);
  });

  it('finds the Brewery issue a person closed already: no comment, no second close', async () => {
    const state = fold([...split(), ...recorded]);
    const github = fakeGitHub();
    github.issue(brewery, 2).state = 'closed';
    const results = await settle(
      breweryCloseEffects({ marks: github.marks('alice'), brewery, login: 'alice' }),
      state,
      '1-1',
    );
    assert.deepEqual(results, ['closed', null]);
    assert.equal(github.issue(brewery, 2).comments.length, 0);
    assert.equal(github.calls.get('setIssueState') ?? 0, 0);
  });

  it('writes the close under the batch the record named, never again under a later breakdown', () => {
    const state = fold([
      ...split(),
      ...recorded,
      eventBuilders['batch.ordered']({ batchId: '1-2', order: { issue: 1 }, routeBy }),
      eventBuilders['order.decomposed']({
        batchId: '1-2',
        subOrders: [
          { issue: 2, repo: lib },
          { issue: 3, repo: web },
        ],
        dependencies: [],
      }),
    ]);
    const effects = breweryCloseEffects({
      marks: fakeGitHub().marks('alice'),
      brewery,
      login: 'alice',
    });
    assert.deepEqual(
      effects.due(state, '1-2').filter(({ effect }) => effect.startsWith('merged.')),
      [],
    );
    assert.deepEqual(
      effects.due(state, '1-1').map(({ effect }) => effect),
      ['merged.2.comment', 'merged.2.issue'],
    );
  });

  it('says in the status of the order who recorded the merge', () => {
    const state = fold([...split(), ...recorded]);
    const batch = state.batches.get('1-1') ?? assert.fail('no batch 1-1');
    assert.match(
      formatOrderStatus(state, [batch], new Map()),
      new RegExp(`#2 merged by hand: ${byHand.replace(/[./]/g, '\\$&')} \\(ada via terminal\\)`),
    );
  });

  it("names only the merges by hand of the order whose batches it is given, never another order's", () => {
    // Order #9, split into #10, whose work a person also merged by hand.
    const other = 'https://github.com/acme/web/pull/77';
    const state = fold([
      ...split(),
      ...recorded,
      eventBuilders['batch.ordered']({ batchId: '9-1', order: { issue: 9 }, routeBy }),
      eventBuilders['order.decomposed']({
        batchId: '9-1',
        subOrders: [{ issue: 10, repo: web }],
        dependencies: [],
      }),
      subOrderMerged(10, other, '9-1'),
    ]);
    const batch = state.batches.get('1-1') ?? assert.fail('no batch 1-1');
    const text = formatOrderStatus(state, [batch], new Map());
    assert.match(text, /#2 merged by hand: /);
    assert.doesNotMatch(text, /#10 merged by hand/);
  });

  it('names the login gh uses in the status comment row, given one (ADR 0509)', async () => {
    const lines = await statusLines(fold([...split(), ...recorded]), 'alice');
    assert.ok(
      lines.includes(`- #2 in acme/lib: <${byHand}>, merged by hand (alice via terminal)`),
      lines.join('\n'),
    );
  });
});
