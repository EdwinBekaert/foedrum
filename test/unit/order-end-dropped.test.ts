// A sub-order a person dropped (ADR 1570) in the end of a split order (ADR 0293): it no longer keeps
// the order open, the order's status comment and `foedrum status` show it as dropped with the
// reason, and its Brewery issue is closed with a comment through the ledger. Recorded events, a
// fake comments host and a fake GitHub, no network.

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
import { subOrderDropped } from '../helpers/sub-order-dropped.ts';

const brewery = 'alice/brewery';
const lib = 'acme/lib';
const web = 'acme/web';
const libPull = 'https://github.com/acme/lib/pull/8';
const webPull = 'https://github.com/acme/web/pull/31';
const libRelease = 'https://github.com/acme/lib/releases/tag/v1.4.0';
const routeBy = '2026-11-01T13:00:00.000Z';
const why = 'measured again first';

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

const ordered = (batchId: string, issue: number, parentBatchId?: string): Event =>
  eventBuilders['batch.ordered']({
    batchId,
    order: { issue },
    ...(parentBatchId === undefined ? {} : { parentBatchId }),
    routeBy,
  });
const brewing = (batchId: string): Event =>
  eventBuilders['step.scheduled']({
    batchId,
    stepId: 'build',
    attempt: 1,
    deadlineAt: routeBy,
  });
const opened = (batchId: string, url: string): Event[] => [
  eventBuilders['effect.applied']({ key: effectKey.encode(pullRequestKey(batchId)), result: url }),
  eventBuilders['batch.on_tap']({ batchId, pullRequests: [url] }),
];
const ended = (batchId: string, pullRequest: string, state: 'merged' | 'closed'): Event =>
  eventBuilders['pull_request.ended']({
    batchId,
    pullRequest,
    state,
  });
const cancelledBatch = (batchId: string): Event =>
  eventBuilders['batch.cancelled']({
    at: '2026-10-15T12:00:00.000Z',
    batchId,
    by: 'ann',
    via: 'terminal',
  });
const released: Event = eventBuilders['release.observed']({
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
    ordered('1-1', 1),
    recipeChosenBy.label({
      batchId: '1-1',
      recipe: 'mash',
      reason: 'label',
      source: 'label',
    }),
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
  ordered('2-1', 2, '1-1'),
  ...opened('2-1', libPull),
  ended('2-1', libPull, 'merged'),
  released,
  ordered('3-1', 3, '1-1'),
  brewing('3-1'),
];
/** Both sub-orders merged. */
const bothMerged: Event[] = [
  ...libReleased,
  ...opened('3-1', webPull),
  ended('3-1', webPull, 'merged'),
];
/** A third sub-order, #4, whose plan entry was marked not ready, which no batch ever brewed. */
const notReady = [
  { issue: 4, entry: entry('docs', 'acme/docs', { ready: false, refinement: 'which pages' }) },
];
/** A second breakdown of order #1 that lists #2, #3 and #4 again. */
const secondBreakdown: Event = eventBuilders['order.decomposed']({
  batchId: '1-1',
  subOrders: [
    { issue: 2, repo: lib },
    { issue: 3, repo: web },
    { issue: 4, repo: 'acme/docs' },
  ],
  dependencies: [{ subOrder: 3, blockedBy: 2, kind: 'release' }],
});
/** The row of #4 in the status comment's lines, or undefined. */
const rowOf4 = (lines: readonly string[]): string | undefined =>
  lines.find((line) => line.startsWith('- #4 in acme/docs: dropped'));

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

const batchOf = (state: State, id = '1-1') =>
  state.batches.get(id) ?? assert.fail(`no batch ${id}`);

describe('a sub-order a person dropped, in the end of its order (ADR 1570)', () => {
  const dropped = [...split(notReady), ...bothMerged, subOrderDropped(4, why, '1-1')];

  it('rolls it up as dropped, with the reason, where it said it needs refinement', async () => {
    const lines = await statusLines(fold(dropped));
    const row = rowOf4(lines);
    assert.ok(row !== undefined, lines.join('\n'));
    assert.ok(row.includes(why), row);
    assert.ok(!row.includes('needs refinement'), row);
  });

  it('no longer keeps the order open, which says it is done', async () => {
    const lines = await statusLines(fold(dropped));
    assert.ok(!lines.some((line) => line.startsWith('Keeps the order open')), lines.join('\n'));
    assert.ok(
      lines.some((line) => line.startsWith('🍻 **Done**')),
      lines.join('\n'),
    );
    assert.ok(!lines.some((line) => line.includes('see to what keeps')), lines.join('\n'));
  });

  it('keeps the terminal user name out of the status comment (ADR 0509)', async () => {
    const lines = await statusLines(fold(dropped), 'alice');
    assert.ok(rowOf4(lines) !== undefined, lines.join('\n'));
    assert.ok(!lines.some((line) => /\bada\b/.test(line)), lines.join('\n'));
  });

  it('shows the order as done in foedrum status', () => {
    const state = fold(dropped);
    assert.equal(statusRow(state, batchOf(state)).slice(2)[0], 'done');
  });

  it('no longer keeps the order open where a person had cancelled its batch', async () => {
    const state = fold([
      ...split(notReady),
      ...bothMerged,
      ordered('4-1', 4, '1-1'),
      cancelledBatch('4-1'),
      subOrderDropped(4, why, '1-1'),
    ]);
    const lines = await statusLines(state);
    assert.ok(rowOf4(lines)?.includes(why), lines.join('\n'));
    assert.ok(!lines.some((line) => line.startsWith('Keeps the order open')), lines.join('\n'));
    assert.ok(
      lines.some((line) => line.startsWith('🍻 **Done**')),
      lines.join('\n'),
    );
  });

  it('names no dropped sub-order among those that brew, while another one still brews', async () => {
    const state = fold([...split(notReady), ...libReleased, subOrderDropped(4, why, '1-1')]);
    const lines = await statusLines(state);
    assert.ok(rowOf4(lines) !== undefined, lines.join('\n'));
    assert.ok(!lines.some((line) => line.startsWith('Keeps the order open')), lines.join('\n'));
    assert.ok(!lines.some((line) => line.startsWith('🍻 **Done**')), lines.join('\n'));
    assert.ok(
      lines.some((line) => line.includes('the sub-orders brew (#2, #3)')),
      lines.join('\n'),
    );
    assert.deepEqual(statusRow(state, batchOf(state)).slice(2), [
      'running',
      'the sub-orders brew (#2, #3)',
    ]);
  });

  it('does not end the order while a sub-order that waited for the dropped one is held', async () => {
    // #3 waits for a release after #2's merge, which a drop of #2 never brings.
    const state = fold([...split(), subOrderDropped(2, why, '1-1')]);
    const lines = await statusLines(state);
    assert.ok(
      lines.some((line) => line.startsWith('- #2 in acme/lib: dropped')),
      lines.join('\n'),
    );
    assert.ok(!lines.some((line) => line.startsWith('🍻 **Done**')), lines.join('\n'));
    const github = fakeGitHub();
    await settle(
      breweryCloseEffects({ marks: github.marks('alice'), brewery, login: 'alice' }),
      state,
      '1-1',
    );
    assert.equal(github.issue(brewery, 1).state, undefined);
  });

  it('asks a person to see to a sub-order held behind a dropped one, in its comment and foedrum status', async () => {
    const state = fold([...split(), subOrderDropped(2, why, '1-1')]);
    const lines = await statusLines(state);
    assert.ok(
      lines.includes('Keeps the order open: #3 (waits for a dropped sub-order)'),
      lines.join('\n'),
    );
    assert.ok(
      lines.includes('🔔 **Waiting for you**: see to what keeps the order open'),
      lines.join('\n'),
    );
    assert.ok(!lines.some((line) => line.includes('the sub-orders brew')), lines.join('\n'));
    assert.deepEqual(statusRow(state, batchOf(state)).slice(2), [
      'waiting for you',
      'see to what keeps the order open (#3)',
    ]);
  });

  it('closes the order, naming the pull requests that merged, once every other sub-order merged', async () => {
    const github = fakeGitHub();
    const closes = breweryCloseEffects({ marks: github.marks('alice'), brewery, login: 'alice' });
    const state = fold(dropped);
    await settle(closes, state, '1-1');
    assert.equal(github.issue(brewery, 1).state, 'closed');
    assert.match(
      github.issue(brewery, 1).comments[0]?.body ?? '',
      /^Every sub-order merged: acme\/lib#8, acme\/web#31\. Foedrum closes this order\.\n\n/,
    );
  });

  it('keeps the order open while a sub-order that is not dropped keeps it open', async () => {
    const state = fold([
      ...split([
        ...notReady,
        { issue: 5, entry: entry('cli', 'acme/cli', { ready: false, refinement: 'which flags' }) },
      ]),
      ...bothMerged,
      subOrderDropped(4, why, '1-1'),
    ]);
    const lines = await statusLines(state);
    assert.ok(lines.includes('Keeps the order open: #5 (needs refinement)'), lines.join('\n'));
    assert.ok(rowOf4(lines) !== undefined, lines.join('\n'));
  });

  it('keeps it dropped through a second breakdown that lists it again', async () => {
    const state = fold([
      ...split(notReady),
      ...bothMerged,
      ordered('4-1', 4, '1-1'),
      cancelledBatch('4-1'),
      subOrderDropped(4, why, '1-1'),
      secondBreakdown,
    ]);
    const lines = await statusLines(state);
    assert.ok(rowOf4(lines)?.includes(why), lines.join('\n'));
    assert.ok(!lines.some((line) => line.startsWith('Keeps the order open')), lines.join('\n'));
    assert.ok(
      lines.some((line) => line.startsWith('🍻 **Done**')),
      lines.join('\n'),
    );
  });

  it('shows the order that a sub-order only waiting keeps open as before (regression test)', async () => {
    const state = fold([
      ...split(notReady),
      ordered('2-1', 2, '1-1'),
      ...opened('2-1', libPull),
      ended('2-1', libPull, 'merged'),
    ]);
    const lines = await statusLines(state);
    assert.ok(lines.includes('- #3 in acme/web: not ordered yet'), lines.join('\n'));
    assert.ok(lines.includes('Keeps the order open: #4 (needs refinement)'), lines.join('\n'));
    assert.equal(rowOf4(lines), undefined);
  });
});

describe('the Brewery issue of a dropped sub-order (ADR 1570)', () => {
  // The terminal recorded `ada`; public text names the login gh uses, `alice`.
  const state = (): State =>
    fold([...split(notReady), ...bothMerged, subOrderDropped(4, why, '1-1')]);
  const comment = new RegExp(
    `^Dropped, not built: ${why}; recorded by alice via terminal; Foedrum closes this issue\\.`,
  );

  it('closes it with a comment that says why and who recorded it', async () => {
    const github = fakeGitHub();
    await settle(
      breweryCloseEffects({ marks: github.marks('alice'), brewery, login: 'alice' }),
      state(),
      '1-1',
    );
    assert.equal(github.issue(brewery, 4).state, 'closed');
    const [said] = github.issue(brewery, 4).comments;
    assert.match(said?.body ?? '', comment);
    const key = effectKey.encode({ batchId: '1-1', effect: 'dropped.4.comment' });
    assert.ok(said?.body.includes(effectMarker(key)), 'the comment carries its key');
  });

  it('writes the comment first, then the close, under the order batch the record named', () => {
    const effects = breweryCloseEffects({
      marks: fakeGitHub().marks('alice'),
      brewery,
      login: 'alice',
    });
    const due = effects.due(state(), '1-1').map(({ effect }) => effect);
    assert.ok(due.includes('dropped.4.comment'), due.join(', '));
    assert.ok(due.includes('dropped.4.issue'), due.join(', '));
    assert.ok(due.indexOf('dropped.4.comment') < due.indexOf('dropped.4.issue'));
  });

  it('says "a person" recorded it where it knows no login (ADR 0509)', async () => {
    const github = fakeGitHub();
    await settle(
      breweryCloseEffects({ marks: github.marks('alice'), brewery, login: undefined }),
      state(),
      '1-1',
    );
    assert.match(
      github.issue(brewery, 4).comments[0]?.body ?? '',
      new RegExp(`^Dropped, not built: ${why}; recorded by a person via terminal; `),
    );
  });

  it('leaves one a person closed already as it is: no comment, no second close', async () => {
    const github = fakeGitHub();
    github.issue(brewery, 4).state = 'closed';
    await settle(
      breweryCloseEffects({ marks: github.marks('alice'), brewery, login: 'alice' }),
      state(),
      '1-1',
    );
    assert.equal(github.issue(brewery, 4).state, 'closed');
    assert.equal(github.issue(brewery, 4).comments.length, 0);
  });

  it('does not write it again under a later breakdown, nor once its keys are applied', async () => {
    const later = fold([
      ...split(notReady),
      subOrderDropped(4, why, '1-1'),
      ordered('1-2', 1),
      { ...secondBreakdown, batchId: '1-2' },
    ]);
    const effects = breweryCloseEffects({
      marks: fakeGitHub().marks('alice'),
      brewery,
      login: 'alice',
    });
    assert.deepEqual(
      effects.due(later, '1-2').filter(({ effect }) => effect.startsWith('dropped.')),
      [],
    );
    assert.deepEqual(
      effects
        .due(later, '1-1')
        .map(({ effect }) => effect)
        .filter((effect) => effect.startsWith('dropped.')),
      ['dropped.4.comment', 'dropped.4.issue'],
    );
  });

  it('says it once after a serve restart: a second run finds the comment and the close made', async () => {
    const github = fakeGitHub();
    await settle(
      breweryCloseEffects({ marks: github.marks('alice'), brewery, login: 'alice' }),
      state(),
      '1-1',
    );
    // The restart reads the same events, and the ledger finds what the first run made.
    await settle(
      breweryCloseEffects({ marks: github.marks('alice'), brewery, login: 'alice' }),
      state(),
      '1-1',
    );
    assert.equal(github.issue(brewery, 4).comments.length, 1);
    assert.equal(github.issue(brewery, 4).state, 'closed');
    assert.equal(github.issue(brewery, 1).comments.length, 1);
  });

  it("says the order's batch has a close still due until the sub-order's close is applied", () => {
    const merged = [...split(notReady), ...bothMerged, subOrderDropped(4, why, '1-1')];
    const applied = (...effects: string[]): Event[] =>
      effects.map((effect) =>
        eventBuilders['effect.applied']({
          key: effectKey.encode({ batchId: '1-1', effect }),
          result: null,
        }),
      );
    // The order's own close went out; its sub-order's did not.
    const orderClosed = fold([...merged, ...applied('close.comment', 'close.issue')]);
    assert.equal(closeStillDue(orderClosed, batchOf(orderClosed)), true);
    const allClosed = fold([
      ...merged,
      ...applied('close.comment', 'close.issue', 'dropped.4.comment', 'dropped.4.issue'),
    ]);
    assert.equal(closeStillDue(allClosed, batchOf(allClosed)), false);
  });

  it("closes a sub-order's own issue as before when nothing was dropped (regression test)", async () => {
    const github = fakeGitHub();
    await settle(
      breweryCloseEffects({ marks: github.marks('alice'), brewery, login: 'alice' }),
      fold([...split(notReady), ...libReleased]),
      '2-1',
    );
    assert.equal(github.issue(brewery, 2).state, 'closed');
    assert.match(github.issue(brewery, 2).comments[0]?.body ?? '', /^Merged as acme\/lib#8; /);
  });
});

describe('foedrum status of an order with a sub-order dropped (ADR 1570)', () => {
  it('says which sub-order was dropped, why, by whom and from where', () => {
    const state = fold([...split(notReady), ...bothMerged, subOrderDropped(4, why, '1-1')]);
    const text = formatOrderStatus(state, [batchOf(state)], new Map());
    assert.ok(text.split('\n').includes(`#4 dropped: ${why} (ada via terminal)`), text);
  });

  it("names only the drops of the order whose batches it is given, never another order's", () => {
    const state = fold([
      ...split(notReady),
      subOrderDropped(4, why, '1-1'),
      ordered('9-1', 9),
      eventBuilders['order.decomposed']({
        batchId: '9-1',
        subOrders: [{ issue: 10, repo: web }],
        dependencies: [],
      }),
      subOrderDropped(10, 'a reason of its own', '9-1'),
    ]);
    const text = formatOrderStatus(state, [batchOf(state)], new Map());
    assert.match(text, /#4 dropped: /);
    assert.doesNotMatch(text, /#10 dropped/);
  });

  it('names no drop of an order where nothing was dropped (regression test)', () => {
    const state = fold([...split(notReady), ...bothMerged]);
    assert.doesNotMatch(formatOrderStatus(state, [batchOf(state)], new Map()), /dropped/);
  });
});

describe('how an order ends when some of its sub-orders were dropped (ADR 1570)', () => {
  const someDropped = (): State =>
    fold([...split(notReady), ...bothMerged, subOrderDropped(4, why, '1-1')]);
  const allDropped = (): State =>
    fold([...split(), subOrderDropped(2, why, '1-1'), subOrderDropped(3, why, '1-1')]);

  it('says on its Done lines that the others merged and which were dropped', async () => {
    const state = someDropped();
    const lines = await statusLines(state);
    assert.ok(
      lines.includes('🍻 **Done**: every sub-order merged or dropped (#4)'),
      lines.join('\n'),
    );
    assert.deepEqual(statusRow(state, batchOf(state)).slice(2), [
      'done',
      'every sub-order merged or dropped (#4)',
    ]);
  });

  it('ends an order whose every sub-order was dropped, with no pull request to name', async () => {
    const state = allDropped();
    const lines = await statusLines(state);
    assert.ok(
      lines.includes('🍻 **Done**: every sub-order merged or dropped (#2, #3)'),
      lines.join('\n'),
    );
    const github = fakeGitHub();
    await settle(
      breweryCloseEffects({ marks: github.marks('alice'), brewery, login: 'alice' }),
      state,
      '1-1',
    );
    assert.equal(github.issue(brewery, 1).state, 'closed');
    assert.match(
      github.issue(brewery, 1).comments[0]?.body ?? '',
      /^Every sub-order was dropped, not built: #2, #3\. Foedrum closes this order\.\n\n/,
    );
  });

  it("names the sub-orders dropped in the order's closing comment, after the pull requests", async () => {
    const github = fakeGitHub();
    await settle(
      breweryCloseEffects({ marks: github.marks('alice'), brewery, login: 'alice' }),
      someDropped(),
      '1-1',
    );
    assert.match(
      github.issue(brewery, 1).comments[0]?.body ?? '',
      /^Every sub-order merged: acme\/lib#8, acme\/web#31\. Foedrum closes this order\.\n\nDropped, not built: #4\.\n\n/,
    );
  });

  it('writes the reason in the sub-order close comment as plain text', async () => {
    const github = fakeGitHub();
    await settle(
      breweryCloseEffects({ marks: github.marks('alice'), brewery, login: 'alice' }),
      fold([...split(notReady), ...bothMerged, subOrderDropped(4, 'see @ann and #12', '1-1')]),
      '1-1',
    );
    assert.match(
      github.issue(brewery, 4).comments[0]?.body ?? '',
      /^Dropped, not built: see &#64;ann and \\#12; recorded by /,
    );
  });
});
