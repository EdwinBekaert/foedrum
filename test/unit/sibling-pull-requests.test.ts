// The pull requests of one order name each other and the merge order: a section of each
// sub-order pull request's body, revised through the ledger as its siblings open and end, and the
// order's status comment, which lists them. Recorded events and a fake code host, no network.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold, type State } from '../../src/engine/fold.ts';
import {
  bodyOwner,
  MAX_SIBLINGS,
  pullRequestKey,
  pullRequestText,
} from '../../src/engine/pull-request.ts';
import type { PullRequestHost } from '../../src/engine/pull-request-actions.ts';
import {
  mayHold,
  siblingEffects,
  siblingSection,
  subOrderPullRequests,
  type VisibilityOf,
} from '../../src/engine/sibling-pull-requests.ts';
import { type StatusComments, statusEffects } from '../../src/engine/status-comment.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipes } from '../helpers/fake-recipes.ts';
import { subOrderMerged } from '../helpers/sub-order-merged.ts';

const brewery = 'alice/brewery';
const lib = 'acme/lib-core';
const web = 'acme/web';
const libPull = 'https://github.com/acme/lib-core/pull/7';
const webPull = 'https://github.com/acme/web/pull/12';
const routeBy = '2026-10-31T13:00:00.000Z';
/** Every target repository public, as an order of public repositories only reads. */
const allPublic: VisibilityOf = () => 'public';

// Order #1, and its sub-orders #2 and #3 brewed as batches under it.
const ordered1 = eventBuilders['batch.ordered']({ batchId: '1-1', order: { issue: 1 }, routeBy });
const ordered2 = eventBuilders['batch.ordered']({
  batchId: '2-1',
  order: { issue: 2 },
  parentBatchId: '1-1',
  routeBy,
});
const ordered3 = eventBuilders['batch.ordered']({
  batchId: '3-1',
  order: { issue: 3 },
  parentBatchId: '1-1',
  routeBy,
});
/** The ledger's open of `batchId`'s pull request, and the batch on tap with it. */
const opened = (batchId: string, url: string): Event[] => [
  eventBuilders['effect.applied']({ key: effectKey.encode(pullRequestKey(batchId)), result: url }),
  eventBuilders['batch.on_tap']({ batchId, pullRequests: [url] }),
];
const libMerges = eventBuilders['pull_request.ended']({
  batchId: '2-1',
  pullRequest: libPull,
  state: 'merged',
});

/**
 * Order #1 split into #3 in acme/web, listed first, and #2 in acme/lib-core, which #3 waits for a
 * release of: the merge order is the dependencies', not the plan's.
 */
const decomposed: Event[] = [
  ordered1,
  eventBuilders['order.decomposed']({
    batchId: '1-1',
    subOrders: [
      { issue: 3, repo: web },
      { issue: 2, repo: lib },
    ],
    dependencies: [{ subOrder: 3, blockedBy: 2, kind: 'release' }],
  }),
  eventBuilders['batch.on_tap']({ batchId: '1-1', pullRequests: [] }),
  ordered2,
  ordered3,
];

/** The body Foedrum opened `batchId`'s pull request with, from its sub-order #`issue`. */
const openedBody = (batchId: string, issue: number): string =>
  pullRequestText({
    title: 'Order',
    closes: { repo: brewery, issue },
    reports: [{ stepId: 'build', summary: 'Built it.', assumptions: [] }],
    key: pullRequestKey(batchId),
  }).body;

/** A code host with the bodies of the pull requests, by URL, recording each update. */
const fakeHost = (bodies: Record<string, string>) => {
  const updates: { url: string; body: string }[] = [];
  const host: Pick<PullRequestHost, 'body' | 'update'> = {
    body: async (url) => bodies[url] ?? assert.fail(`no pull request ${url}`),
    update: async (url, body) => {
      updates.push({ url, body });
      bodies[url] = body;
    },
  };
  return { host, updates, bodies };
};

/**
 * One pass of the driver over the effects of `batchIds`: each due key found first, else applied,
 * and recorded. `killAfter` stops before the record of that many applied effects, as a kill does.
 */
const pass = async (
  effects: ReturnType<typeof siblingEffects>,
  state: State,
  batchIds: readonly string[],
  killAfter?: number,
): Promise<State> => {
  let current = state;
  let applied = 0;
  for (const batchId of batchIds) {
    for (const key of effects.due(current, batchId)) {
      const text = effectKey.encode(key);
      if (current.effects.has(text)) continue;
      const found = await effects.target.find(text);
      const result = found === undefined ? await effects.target.apply(text) : found.result;
      if (found === undefined && killAfter !== undefined && ++applied > killAfter) return current;
      current = fold([eventBuilders['effect.applied']({ key: text, result })], current);
    }
  }
  return current;
};

describe('what a text posted on a public pull request may name', () => {
  it('holds no private repository it writes with other capitals', () => {
    const visibility: VisibilityOf = (repo) => (repo === brewery ? 'private' : 'public');

    assert.equal(mayHold(visibility, web, [brewery], 'see ALICE/Brewery for why'), false);
    assert.equal(mayHold(visibility, web, [brewery], 'see the pull request for why'), true);
  });
});

describe('sibling pull requests (ADR 0292)', () => {
  it('names the second pull request in the first one once the second opens', async () => {
    // As the intake brews them: #3 has no batch until #2's pull request merged.
    const libOnly = fold([...decomposed, ...opened('2-1', libPull)]);
    const { host, bodies } = fakeHost({ [libPull]: openedBody('2-1', 2) });
    const effects = siblingEffects({ host, visibility: allPublic });
    const before = await pass(effects, libOnly, ['2-1', '3-1']);
    assert.doesNotMatch(bodies[libPull] ?? '', /acme\/web#12/);
    bodies[webPull] = openedBody('3-1', 3);
    const libMerged = fold([libMerges, ...opened('3-1', webPull)], before);
    await pass(effects, libMerged, ['2-1', '3-1']);
    assert.match(bodies[libPull] ?? '', /acme\/web#12/);
    assert.match(bodies[webPull] ?? '', /acme\/lib-core#7/);
    // Still Foedrum's own, so a later round renders it again.
    assert.equal(bodyOwner('2-1', bodies[libPull] ?? '').kind, 'own');
  });

  it('gives both pull requests the merge order of the plan dependencies', () => {
    const state = fold([...decomposed, ...opened('2-1', libPull), ...opened('3-1', webPull)]);
    assert.deepEqual(
      subOrderPullRequests(state, 1).map(({ subOrder, pullRequest, state }) => [
        subOrder,
        pullRequest,
        state,
      ]),
      [
        [2, libPull, 'open'],
        [3, webPull, 'open'],
      ],
    );
    // Each body names itself as this pull request, and its sibling by its reference.
    assert.deepEqual((siblingSection(state, '2-1', allPublic) ?? '').split('\n').slice(2, 4), [
      '1. This pull request, in acme/lib-core: merge first (acme/web#12 waits for its release).',
      '2. acme/web#12: open, merge after this pull request merges and acme/lib-core has a release after it.',
    ]);
    assert.deepEqual((siblingSection(state, '3-1', allPublic) ?? '').split('\n').slice(2, 4), [
      '1. acme/lib-core#7: open, merge first (this pull request waits for its release).',
      '2. This pull request, in acme/web: merge after acme/lib-core#7 merges and acme/lib-core has a release after it.',
    ]);
  });

  it("leaves out a person's entry that waits for a branch: it has no pull request to merge (issue #1940)", () => {
    // #4 is a person's entry in the repository of #2, and it waits for #2's branch.
    const withEntry = [
      ordered1,
      eventBuilders['order.decomposed']({
        batchId: '1-1',
        subOrders: [
          { issue: 3, repo: web },
          { issue: 2, repo: lib },
          { issue: 4, repo: lib, touches: ['.claude/rules/demo.md'] },
        ],
        dependencies: [
          { subOrder: 3, blockedBy: 2, kind: 'release' },
          { subOrder: 4, blockedBy: 2, kind: 'branch' },
        ],
      }),
      eventBuilders['batch.on_tap']({ batchId: '1-1', pullRequests: [] }),
      ordered2,
      ordered3,
      ...opened('2-1', libPull),
      ...opened('3-1', webPull),
    ];
    const state = fold(withEntry);
    assert.deepEqual(
      subOrderPullRequests(state, 1).map(({ subOrder }) => subOrder),
      [2, 3],
    );
    // As in the order with no entry: the waiter of #2 is #3 alone, and no line is #4's.
    const section = (siblingSection(state, '2-1', allPublic) ?? '').split('\n');
    assert.deepEqual(section.slice(2, 4), [
      '1. This pull request, in acme/lib-core: merge first (acme/web#12 waits for its release).',
      '2. acme/web#12: open, merge after this pull request merges and acme/lib-core has a release after it.',
    ]);
    assert.ok(!section.some((line) => line.startsWith('3. ')), section.join('\n'));
  });

  it("renders the open's section as the next pass finds it, so the open needs no second write", async () => {
    const before = fold([...decomposed, ...opened('2-1', libPull)]);
    const atOpen = siblingSection(before, '3-1', allPublic) ?? assert.fail('no section');
    const { host, updates } = fakeHost({
      [libPull]: openedBody('2-1', 2),
      [webPull]: pullRequestText({
        title: 'Order',
        closes: { repo: brewery, issue: 3 },
        reports: [],
        key: pullRequestKey('3-1'),
        siblings: atOpen,
      }).body,
    });
    const settled = await pass(siblingEffects({ host, visibility: allPublic }), before, ['2-1']);
    updates.length = 0;
    const after = await pass(
      siblingEffects({ host, visibility: allPublic }),
      fold(opened('3-1', webPull), settled),
      ['3-1'],
    );
    assert.equal(after.effects.size, settled.effects.size + 2);
    assert.deepEqual(updates, []);
  });

  it('stops writing a merged body once every sibling has a pull request', async () => {
    const { host, updates } = fakeHost({
      [libPull]: openedBody('2-1', 2),
      [webPull]: openedBody('3-1', 3),
    });
    // Revised while open, as every pass after the open does.
    const libOpen = await pass(
      siblingEffects({ host, visibility: allPublic }),
      fold([...decomposed, ...opened('2-1', libPull)]),
      ['2-1'],
    );
    updates.length = 0;
    const both = fold([libMerges, ...opened('3-1', webPull)], libOpen);
    const settled = await pass(siblingEffects({ host, visibility: allPublic }), both, [
      '2-1',
      '3-1',
    ]);
    assert.deepEqual(updates.map(({ url }) => url).sort(), [libPull, webPull]);
    updates.length = 0;
    await pass(
      siblingEffects({ host, visibility: allPublic }),
      fold(
        [
          eventBuilders['pull_request.ended']({
            batchId: '3-1',
            pullRequest: webPull,
            state: 'merged',
          }),
        ],
        settled,
      ),
      ['2-1', '3-1'],
    );
    // The merged lib-core body names every sibling already, so a later end leaves it as it is.
    assert.deepEqual(updates, []);
  });

  it('leaves a merged body it never revised as it is, as one merged before this change', async () => {
    const libMerged = fold([...decomposed, ...opened('2-1', libPull), libMerges]);
    const opening = openedBody('2-1', 2);
    const { host, updates } = fakeHost({ [libPull]: opening });
    const effects = siblingEffects({ host, visibility: allPublic });
    assert.notEqual(siblingSection(libMerged, '2-1', allPublic), undefined);
    assert.deepEqual(effects.due(libMerged, '2-1'), []);
    await pass(effects, libMerged, ['2-1']);
    assert.deepEqual(updates, []);
  });

  it("gives an older batch's pull request no section once a newer batch of its sub-order opened one", () => {
    const newer = 'https://github.com/acme/lib-core/pull/8';
    const state = fold([
      ...decomposed,
      ...opened('2-1', libPull),
      eventBuilders['batch.ordered']({
        batchId: '2-2',
        order: { issue: 2 },
        parentBatchId: '1-1',
        routeBy,
      }),
      ...opened('2-2', newer),
    ]);
    assert.equal(siblingSection(state, '2-1', allPublic), undefined);
    assert.match(siblingSection(state, '3-1', allPublic) ?? '', /acme\/lib-core#8/);
    assert.match(
      siblingSection(state, '2-2', allPublic) ?? '',
      /This pull request, in acme\/lib-core/,
    );
  });

  it('renders the opened body with the sibling section first', () => {
    const state = fold([...decomposed, ...opened('2-1', libPull)]);
    const section = siblingSection(state, '3-1', allPublic) ?? assert.fail('no section');
    const { body } = pullRequestText({
      title: 'Order',
      closes: { repo: brewery, issue: 3 },
      reports: [],
      key: pullRequestKey('3-1'),
      siblings: section,
    });
    assert.ok(body.startsWith(section), body);
    assert.match(section, /acme\/lib-core#7/);
  });

  it('renders the body again when a sibling merges', async () => {
    const both = fold([...decomposed, ...opened('2-1', libPull), ...opened('3-1', webPull)]);
    const { host, bodies, updates } = fakeHost({
      [libPull]: openedBody('2-1', 2),
      [webPull]: openedBody('3-1', 3),
    });
    const effects = siblingEffects({ host, visibility: allPublic });
    const settled = await pass(effects, both, ['2-1', '3-1']);
    assert.match(bodies[webPull] ?? '', /acme\/lib-core#7[^\n]*open/);
    updates.length = 0;
    await pass(effects, fold([libMerges], settled), ['2-1', '3-1']);
    // Only the open one: a merged pull request's body is the merge commit's already.
    assert.deepEqual(
      updates.map(({ url }) => url),
      [webPull],
    );
    assert.match(bodies[webPull] ?? '', /acme\/lib-core#7[^\n]*merged/);
  });

  it('names neither the Brewery issue nor the Brewery repository in the sibling section', () => {
    const state = fold([...decomposed, ...opened('2-1', libPull), ...opened('3-1', webPull)]);
    for (const batchId of ['2-1', '3-1']) {
      const section = siblingSection(state, batchId, allPublic) ?? assert.fail('no section');
      assert.doesNotMatch(section, /alice\/brewery|brewery/i);
      // No bare issue number: GitHub would link it to the target repository's own issue.
      assert.doesNotMatch(section, /(^|[^\w/-])#\d/m);
    }
  });

  it('leaves a body a person edited as it is', async () => {
    const both = fold([...decomposed, ...opened('2-1', libPull), ...opened('3-1', webPull)]);
    const edited = `${openedBody('2-1', 2)}\n\nA reviewer's note.`;
    const { host, bodies, updates } = fakeHost({
      [libPull]: edited,
      [webPull]: openedBody('3-1', 3),
    });
    const settled = await pass(siblingEffects({ host, visibility: allPublic }), both, [
      '2-1',
      '3-1',
    ]);
    assert.equal(bodies[libPull], edited);
    assert.deepEqual(
      updates.map(({ url }) => url),
      [webPull],
    );
    // Recorded as left, so the next pass asks nothing again.
    updates.length = 0;
    await pass(siblingEffects({ host, visibility: allPublic }), settled, ['2-1', '3-1']);
    assert.deepEqual(updates, []);
  });

  it('writes nothing twice after a kill between two body updates', async () => {
    const both = fold([...decomposed, ...opened('2-1', libPull), ...opened('3-1', webPull)]);
    const { host, bodies, updates } = fakeHost({
      [libPull]: openedBody('2-1', 2),
      [webPull]: openedBody('3-1', 3),
    });
    // The first body is updated and the driver killed before it records it.
    const killed = await pass(
      siblingEffects({ host, visibility: allPublic }),
      both,
      ['2-1', '3-1'],
      0,
    );
    assert.equal(updates.length, 1);
    assert.equal(killed.effects.size, both.effects.size);
    const after = await pass(siblingEffects({ host, visibility: allPublic }), killed, [
      '2-1',
      '3-1',
    ]);
    assert.deepEqual(
      updates.map(({ url }) => url),
      [libPull, webPull],
    );
    assert.equal(after.effects.size, both.effects.size + 2);
    assert.equal(bodyOwner('2-1', bodies[libPull] ?? '').kind, 'own');
  });

  it("lists the sub-orders' pull requests with their state in the order's status comment", async () => {
    const state = fold([...decomposed, ...opened('2-1', libPull), libMerges]);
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
      clock: () => new Date('2026-10-31T12:00:00.000Z'),
    });
    const [key] = status.due(state, '1-1');
    assert.ok(key !== undefined);
    await status.target.apply(effectKey.encode(key));
    const lines = (created[0] ?? '').split('\n');
    assert.ok(
      lines.includes('- #2 in acme/lib-core: <https://github.com/acme/lib-core/pull/7>, merged'),
      created[0],
    );
    assert.ok(lines.includes('- #3 in acme/web: queued, no pull request yet'), created[0]);
  });

  it('gives an order with one sub-order no sibling section (regression test)', () => {
    const state = fold([
      ordered1,
      eventBuilders['order.decomposed']({
        batchId: '1-1',
        subOrders: [{ issue: 2, repo: lib }],
        dependencies: [],
      }),
      ordered2,
      ...opened('2-1', libPull),
    ]);
    assert.equal(siblingSection(state, '2-1', allPublic), undefined);
  });

  it('gives a plain order with no plan no sibling section (regression test)', () => {
    const state = fold([
      eventBuilders['batch.ordered']({ batchId: '5-1', order: { issue: 5 }, routeBy }),
      ...opened('5-1', libPull),
    ]);
    assert.equal(siblingSection(state, '5-1', allPublic), undefined);
  });

  it('replaces the old section whole and keeps the rest of the body byte for byte (regression test)', async () => {
    const both = fold([...decomposed, ...opened('2-1', libPull), ...opened('3-1', webPull)]);
    const opening = openedBody('3-1', 3);
    const { host, bodies } = fakeHost({ [libPull]: openedBody('2-1', 2), [webPull]: opening });
    const effects = siblingEffects({ host, visibility: allPublic });
    const settled = await pass(effects, both, ['2-1', '3-1']);
    await pass(effects, fold([libMerges], settled), ['3-1']);
    const body = bodies[webPull] ?? '';
    assert.equal(body.split('## Pull requests of this order').length, 2, body);
    assert.match(body, /acme\/lib-core#7: merged/);
    assert.doesNotMatch(body, /acme\/lib-core#7: open/);
    // Below the section, the opened body as it was, up to its marker.
    const rest = body.slice(body.indexOf('<!-- foedrum:siblings -->\n\n') + 27);
    const above = (text: string) => text.slice(0, text.lastIndexOf('\n\n<!-- foedrum:['));
    assert.equal(above(rest), above(opening));
  });

  it('asks for no revision once the section it recorded is the one it would write (regression test)', async () => {
    const both = fold([...decomposed, ...opened('2-1', libPull), ...opened('3-1', webPull)]);
    const { host } = fakeHost({ [libPull]: openedBody('2-1', 2), [webPull]: openedBody('3-1', 3) });
    const effects = siblingEffects({ host, visibility: allPublic });
    const settled = await pass(effects, both, ['2-1', '3-1']);
    assert.equal(settled.effects.size, both.effects.size + 2);
    assert.deepEqual(effects.due(settled, '2-1'), []);
    assert.deepEqual(effects.due(settled, '3-1'), []);
  });

  it('keeps room in every body for the longest sibling section (regression test)', () => {
    const state = fold([...decomposed, ...opened('2-1', libPull)]);
    const section = siblingSection(state, '3-1', allPublic) ?? assert.fail('no section');
    const cell = 'x'.repeat(190);
    const { body } = pullRequestText({
      title: 'Order',
      closes: { repo: brewery, issue: 3 },
      reports: [
        {
          stepId: 'build',
          summary: 'Built it.',
          assumptions: [],
          // What the review left is what grows the body.
          dismissed: [
            { file: 'src/a.ts', disposition: 'dismissed' as const, why: 'y'.repeat(100_000) },
          ],
          sections: {
            beforeAfter: Array.from({ length: 70 }, () => ({
              case: cell,
              before: cell,
              after: cell,
            })),
          },
        },
      ],
      key: pullRequestKey('3-1'),
      siblings: section,
    });
    // A later revision may write the longest section in place of this one, within GitHub's limit.
    assert.ok(body.length - section.length + MAX_SIBLINGS <= 65_536, String(body.length));
  });

  it('cuts a section of many sub-orders to its room, counting the rest (regression test)', () => {
    const many = Array.from({ length: 100 }, (_, at) => ({
      issue: 10 + at,
      repo: `acme/${'r'.repeat(90)}${at}`,
    }));
    const state = fold([
      ordered1,
      eventBuilders['order.decomposed']({ batchId: '1-1', subOrders: many, dependencies: [] }),
      eventBuilders['batch.ordered']({
        batchId: '10-1',
        order: { issue: 10 },
        parentBatchId: '1-1',
        routeBy,
      }),
    ]);
    const section = siblingSection(state, '10-1', allPublic) ?? assert.fail('no section');
    assert.ok(section.length <= MAX_SIBLINGS, String(section.length));
    assert.match(
      section,
      /\nAnd \d+ more pull requests of this order\.\n<!-- foedrum:siblings -->$/,
    );
  });

  it('leaves out a cancelled sub-order, and gives a cancelled one no section (regression test)', () => {
    const three = eventBuilders['order.decomposed']({
      batchId: '1-1',
      subOrders: [
        { issue: 2, repo: lib },
        { issue: 3, repo: web },
        { issue: 4, repo: 'acme/cli' },
      ],
      dependencies: [],
    });
    const two = eventBuilders['order.decomposed']({
      batchId: '1-1',
      subOrders: [
        { issue: 2, repo: lib },
        { issue: 3, repo: web },
      ],
      dependencies: [],
    });
    const state = fold([
      ordered1,
      three,
      eventBuilders['batch.ordered']({
        batchId: '4-1',
        order: { issue: 4 },
        parentBatchId: '1-1',
        routeBy,
      }),
      two,
      ordered2,
    ]);
    assert.doesNotMatch(
      siblingSection(state, '2-1', allPublic) ?? assert.fail('no section'),
      /acme\/cli/,
    );
    assert.equal(siblingSection(state, '4-1', allPublic), undefined);
  });

  it("gives a claimed issue's batch no section, though its number is a sub-order's (regression test)", () => {
    const state = fold([
      ...decomposed,
      eventBuilders['batch.ordered']({ batchId: '9-1', order: { issue: 2, repo: lib }, routeBy }),
    ]);
    assert.notEqual(siblingSection(state, '2-1', allPublic), undefined);
    assert.equal(siblingSection(state, '9-1', allPublic), undefined);
  });

  it("keeps the plan's order where no dependency orders sub-orders (regression test)", () => {
    const state = fold([
      ordered1,
      eventBuilders['order.decomposed']({
        batchId: '1-1',
        subOrders: [
          { issue: 3, repo: web },
          { issue: 2, repo: lib },
          { issue: 4, repo: 'acme/cli' },
        ],
        dependencies: [],
      }),
    ]);
    assert.deepEqual(
      subOrderPullRequests(state, 1).map(({ subOrder }) => subOrder),
      [3, 2, 4],
    );
  });

  it('places a sub-order whose blocker the latest breakdown cancelled, in the plan order (regression test)', () => {
    const first = eventBuilders['order.decomposed']({
      batchId: '1-1',
      subOrders: [
        { issue: 3, repo: web },
        { issue: 4, repo: 'acme/cli' },
        { issue: 2, repo: lib },
      ],
      dependencies: [{ subOrder: 3, blockedBy: 4, kind: 'code' }],
    });
    const again = eventBuilders['order.decomposed']({
      batchId: '1-1',
      subOrders: [
        { issue: 3, repo: web },
        { issue: 2, repo: lib },
      ],
      dependencies: [{ subOrder: 3, blockedBy: 4, kind: 'code' }],
    });
    const state = fold([ordered1, first, again]);
    assert.deepEqual(
      subOrderPullRequests(state, 1).map(({ subOrder }) => subOrder),
      [3, 2],
    );
  });

  it('asks for no revision of a pull request closed without merging (regression test)', async () => {
    const both = fold([...decomposed, ...opened('2-1', libPull), ...opened('3-1', webPull)]);
    const { host, updates } = fakeHost({
      [libPull]: openedBody('2-1', 2),
      [webPull]: openedBody('3-1', 3),
    });
    const closed = fold(
      [
        eventBuilders['pull_request.ended']({
          batchId: '2-1',
          pullRequest: libPull,
          state: 'closed',
        }),
      ],
      both,
    );
    const effects = siblingEffects({ host, visibility: allPublic });
    assert.deepEqual(effects.due(closed, '2-1'), []);
    await pass(effects, closed, ['2-1', '3-1']);
    assert.deepEqual(
      updates.map(({ url }) => url),
      [webPull],
    );
  });

  it("names five of a line's blockers, each by its Brewery issue, and counts the rest (#316)", () => {
    const others = [2, 3, 4, 5, 6, 7];
    const state = fold([
      ordered1,
      eventBuilders['order.decomposed']({
        batchId: '1-1',
        subOrders: [
          ...others.map((issue) => ({ issue, repo: `acme/lib${issue}` })),
          { issue: 8, repo: web },
        ],
        dependencies: others.map((blockedBy) => ({
          subOrder: 8,
          blockedBy,
          kind: 'code' as const,
        })),
      }),
      eventBuilders['batch.ordered']({
        batchId: '8-1',
        order: { issue: 8 },
        parentBatchId: '1-1',
        routeBy,
      }),
    ]);
    const own = (siblingSection(state, '8-1', allPublic, brewery) ?? '')
      .split('\n')
      .find((line) => line.startsWith('7. '));
    const merges = [2, 3, 4, 5, 6].map((issue) => `${issueRef(issue)} merges`).join(' and ');
    assert.match(
      own ?? '',
      new RegExp(`^7\\. This pull request, in acme/web: merge after ${merges} and 1 more\\.$`),
    );
  });

  it('words a code dependency, no dependency and a closed sibling (regression test)', () => {
    const split = (dependencies: Extract<Event, { type: 'order.decomposed' }>['dependencies']) =>
      fold([
        ordered1,
        eventBuilders['order.decomposed']({
          batchId: '1-1',
          subOrders: [
            { issue: 2, repo: lib },
            { issue: 3, repo: web },
          ],
          dependencies,
        }),
        ordered2,
        ordered3,
        ...opened('2-1', libPull),
        eventBuilders['pull_request.ended']({
          batchId: '2-1',
          pullRequest: libPull,
          state: 'closed',
        }),
      ]);
    const lines = (state: State) =>
      (siblingSection(state, '3-1', allPublic) ?? '').split('\n').slice(2, 4);
    assert.deepEqual(lines(split([{ subOrder: 3, blockedBy: 2, kind: 'code' }])), [
      '1. acme/lib-core#7: closed without merging, merge first (this pull request waits for its merge).',
      '2. This pull request, in acme/web: merge after acme/lib-core#7 merges.',
    ]);
    assert.deepEqual(lines(split([])), [
      '1. acme/lib-core#7: closed without merging, merge in any order.',
      '2. This pull request, in acme/web: merge in any order.',
    ]);
  });
});

const billing = 'acme/internal-billing';
const billingPull = 'https://github.com/acme/internal-billing/pull/4';

/**
 * Order #1 split into #3 in acme/web, which waits for a release of #2 in acme/internal-billing,
 * both pull requests open.
 */
const billed = (more: Event[] = []): State =>
  fold([
    ordered1,
    eventBuilders['order.decomposed']({
      batchId: '1-1',
      subOrders: [
        { issue: 3, repo: web },
        { issue: 2, repo: billing },
      ],
      dependencies: [{ subOrder: 3, blockedBy: 2, kind: 'release' }],
    }),
    eventBuilders['batch.on_tap']({ batchId: '1-1', pullRequests: [] }),
    ordered2,
    ordered3,
    ...opened('2-1', billingPull),
    ...more,
  ]);

/** The visibility of each repository by name, any other unknown. */
const visibilityOf =
  (known: Record<string, 'public' | 'internal' | 'private'>): VisibilityOf =>
  (repo) =>
    known[repo] ?? 'unknown';

/** The section's lines that place the pull requests, without its heading and intro. */
const placed = (state: State, batchId: string, visibility: VisibilityOf): string[] =>
  (siblingSection(state, batchId, visibility) ?? assert.fail('no section'))
    .split('\n')
    .slice(2, -1);

const hiddenBilling = [
  '1. A pull request in a private repository: open, merge first (this pull request waits for its release).',
  '2. This pull request, in acme/web: merge after pull request 1 (in a private repository) merges and its repository has a release after it.',
];

describe('a sibling in a private repository (ADR 0300)', () => {
  it("names no private sibling's repository or number in a public pull request", async () => {
    const state = billed(opened('3-1', webPull));
    const visibility = visibilityOf({ [web]: 'public', [billing]: 'private' });
    assert.deepEqual(placed(state, '3-1', visibility), hiddenBilling);
    // Written so on the public pull request's body by the revision too.
    const { host, bodies } = fakeHost({
      [billingPull]: openedBody('2-1', 2),
      [webPull]: openedBody('3-1', 3),
    });
    await pass(siblingEffects({ host, visibility }), state, ['3-1']);
    assert.match(bodies[webPull] ?? '', /A pull request in a private repository: open/);
    assert.doesNotMatch(bodies[webPull] ?? '', /internal-billing|#4\b|pull\/4/);
  });

  it('names a sibling whose visibility could not be read as a private one', () => {
    const state = billed(opened('3-1', webPull));
    assert.deepEqual(placed(state, '3-1', visibilityOf({ [web]: 'public' })), hiddenBilling);
  });

  it('names no private sibling in a pull request whose own visibility could not be read', () => {
    const state = billed(opened('3-1', webPull));
    assert.deepEqual(placed(state, '3-1', visibilityOf({ [billing]: 'private' })), hiddenBilling);
    // A public sibling is named all the same.
    assert.deepEqual(
      placed(state, '3-1', visibilityOf({ [billing]: 'public' }))[0],
      [
        '1. acme/internal-billing#4: open, merge first (this pull request waits for its release).',
      ][0],
    );
  });

  it('names no private sibling in a pull request in an internal repository (regression test)', () => {
    const state = billed(opened('3-1', webPull));
    assert.deepEqual(
      placed(state, '3-1', visibilityOf({ [web]: 'internal', [billing]: 'private' })),
      hiddenBilling,
    );
  });

  it('names an internal sibling in an internal pull request, and hides it in a public one', () => {
    const state = billed(opened('3-1', webPull));
    assert.deepEqual(
      placed(state, '3-1', visibilityOf({ [web]: 'internal', [billing]: 'internal' })),
      [
        '1. acme/internal-billing#4: open, merge first (this pull request waits for its release).',
        '2. This pull request, in acme/web: merge after acme/internal-billing#4 merges and acme/internal-billing has a release after it.',
      ],
    );
    assert.deepEqual(
      placed(state, '3-1', visibilityOf({ [web]: 'public', [billing]: 'internal' })),
      hiddenBilling,
    );
  });

  it('numbers two private siblings apart, and hides one not opened yet', () => {
    const state = fold([
      ordered1,
      eventBuilders['order.decomposed']({
        batchId: '1-1',
        subOrders: [
          { issue: 3, repo: web },
          { issue: 2, repo: billing },
          { issue: 4, repo: 'acme/ledger' },
        ],
        dependencies: [
          { subOrder: 3, blockedBy: 2, kind: 'code' },
          { subOrder: 3, blockedBy: 4, kind: 'code' },
        ],
      }),
      ordered2,
      ordered3,
      ...opened('2-1', billingPull),
      ...opened('3-1', webPull),
    ]);
    const lines = placed(state, '3-1', visibilityOf({ [web]: 'public', [billing]: 'private' }));
    assert.deepEqual(lines, [
      '1. A pull request in a private repository: open, merge first (this pull request waits for its merge).',
      '2. A pull request in a private repository: not opened yet, merge first (this pull request waits for its merge).',
      '3. This pull request, in acme/web: merge after pull request 1 (in a private repository) merges and pull request 2 (in a private repository) merges.',
    ]);
    assert.doesNotMatch(lines.join('\n'), /ledger|billing/);
  });
  it('names its siblings as before in a private pull request (regression test)', () => {
    const state = billed(opened('3-1', webPull));
    assert.deepEqual(
      placed(state, '2-1', visibilityOf({ [web]: 'public', [billing]: 'private' })),
      [
        '1. This pull request, in acme/internal-billing: merge first (acme/web#12 waits for its release).',
        '2. acme/web#12: open, merge after this pull request merges and acme/internal-billing has a release after it.',
      ],
    );
  });

  it('names every sibling as before when every repository is public (regression test)', () => {
    const state = billed(opened('3-1', webPull));
    assert.deepEqual(placed(state, '3-1', visibilityOf({ [web]: 'public', [billing]: 'public' })), [
      '1. acme/internal-billing#4: open, merge first (this pull request waits for its release).',
      '2. This pull request, in acme/web: merge after acme/internal-billing#4 merges and acme/internal-billing has a release after it.',
    ]);
  });

  it("writes no second revision after the open's section with a private sibling (regression test)", async () => {
    const visibility = visibilityOf({ [web]: 'public', [billing]: 'private' });
    const before = billed();
    const atOpen = siblingSection(before, '3-1', visibility) ?? assert.fail('no section');
    const { host, updates } = fakeHost({
      [billingPull]: openedBody('2-1', 2),
      [webPull]: pullRequestText({
        title: 'Order',
        closes: { repo: brewery, issue: 3 },
        reports: [],
        key: pullRequestKey('3-1'),
        siblings: atOpen,
      }).body,
    });
    const after = await pass(siblingEffects({ host, visibility }), billed(opened('3-1', webPull)), [
      '3-1',
    ]);
    // Found as the open wrote it: recorded, and nothing updated.
    assert.equal(after.effects.size, billed(opened('3-1', webPull)).effects.size + 1);
    assert.deepEqual(updates, []);
  });

  it('names the pull request a person recorded a sub-order merged in as its own (ADR 1496)', () => {
    const byHand = 'https://github.com/acme/lib-core/pull/9';
    const state = fold([
      ...decomposed,
      subOrderMerged(2, byHand, '1-1'),
      ...opened('3-1', webPull),
    ]);
    assert.deepEqual(subOrderPullRequests(state, 1), [
      {
        subOrder: 2,
        repo: 'acme/lib-core',
        pullRequest: byHand,
        state: 'merged',
        byHand: { by: 'ada', via: 'terminal' },
      },
      { subOrder: 3, repo: 'acme/web', pullRequest: webPull, state: 'open' },
    ]);
    assert.match(siblingSection(state, '3-1', allPublic) ?? '', /1\. acme\/lib-core#9: merged/);
  });
});

const cli = 'acme/cli';
const cliPull = 'https://github.com/acme/cli/pull/5';
const planAt = '2026-10-31T12:00:00.000Z';
/** A Brewery issue's reference as a line names it: with or without its owner. */
const issueRef = (issue: number): string => `(?:\\S*\\/)?brewery#${issue}`;

/** The sub-order `id` of an approved plan, in `repo`, titled `title`. */
const plannedEntry = (id: string, repo: string, title: string): Record<string, unknown> => ({
  id,
  title,
  repo,
  size: { lines: 120, mechanism: 'one writer' },
  doneWhen: ['the writer saves the page'],
  touches: [{ path: 'src/writer.ts' }],
  dependencies: [],
  recipe: 'nip',
  why: 'a test pins it',
  ready: true,
});

/** Order #1 planned with `entries`, approved, and split into the sub-orders #2, #3, … in their order. */
const approvedPlan = (
  entries: readonly { id: string; repo: string; title: string }[],
  dependencies: Extract<Event, { type: 'order.decomposed' }>['dependencies'],
): Event[] => [
  ordered1,
  eventBuilders['step.scheduled']({
    batchId: '1-1',
    stepId: 'plan',
    attempt: 1,
    deadlineAt: planAt,
  }),
  eventBuilders['step.started']({
    at: planAt,
    batchId: '1-1',
    stepId: 'plan',
    attempt: 1,
  }),
  eventBuilders['step.finished']({
    at: planAt,
    batchId: '1-1',
    stepId: 'plan',
    attempt: 1,
    outcome: {
      kind: 'succeeded',
      output: {
        status: 'done',
        summary: 'Planned',
        assumptions: [],
        subOrders: entries.map(({ id, repo, title }) => plannedEntry(id, repo, title)),
      } as unknown as null,
    },
  }),
  eventBuilders['batch.approved']({
    batchId: '1-1',
    stepId: 'plan',
    attempt: 1,
    plan: '0123456789abcdef',
    by: 'ann',
    via: 'terminal',
    at: planAt,
  }),
  eventBuilders['order.decomposed']({
    batchId: '1-1',
    plan: { stepId: 'plan', attempt: 1 },
    subOrders: entries.map(({ id, repo }, at) => ({ issue: 2 + at, repo, entry: id })),
    dependencies,
  }),
  eventBuilders['batch.on_tap']({ batchId: '1-1', pullRequests: [] }),
];

const subOrderBatch = (issue: number): Event =>
  eventBuilders['batch.ordered']({
    batchId: `${issue}-1`,
    order: { issue },
    parentBatchId: '1-1',
    routeBy,
  });

/**
 * Sub-order #2 in acme/lib-core, which #3 in acme/web and #4 in acme/cli wait for the merge of;
 * only #2 has a pull request.
 */
const libBlocks = (titles: readonly [string, string, string], more: Event[] = []): State =>
  fold([
    ...approvedPlan(
      [
        { id: 'lib', repo: lib, title: titles[0] },
        { id: 'web', repo: web, title: titles[1] },
        { id: 'cli', repo: cli, title: titles[2] },
      ],
      [
        { subOrder: 3, blockedBy: 2, kind: 'code' },
        { subOrder: 4, blockedBy: 2, kind: 'code' },
      ],
    ),
    subOrderBatch(2),
    ...opened('2-1', libPull),
    ...more,
  ]);
const titles = ['Add the sync job', 'Add the web flag', 'Add the cli report'] as const;

describe('a sibling with no pull request yet is named by its Brewery issue and title (#316)', () => {
  it('names two waiting sub-orders apart, each by its Brewery issue and title', () => {
    const section = siblingSection(libBlocks(titles), '2-1', allPublic, brewery) ?? '';
    const lines = section.split('\n').slice(2, -1);
    assert.match(
      lines[0] ?? '',
      new RegExp(
        `^1\\. This pull request, in acme/lib-core: merge first \\(${issueRef(3)}: Add the web flag waits for its merge, ${issueRef(4)}: Add the cli report waits for its merge\\)\\.$`,
      ),
    );
    assert.match(
      lines[1] ?? '',
      new RegExp(
        `^2\\. ${issueRef(3)}: Add the web flag: not opened yet, merge after this pull request merges\\.$`,
      ),
    );
    assert.match(
      lines[2] ?? '',
      new RegExp(
        `^3\\. ${issueRef(4)}: Add the cli report: not opened yet, merge after this pull request merges\\.$`,
      ),
    );
  });

  it('names, in a sibling’s own section, the other waiting sub-order by its issue and title and the blocker by its link', () => {
    const state = libBlocks(titles, [subOrderBatch(3)]);
    const lines = (siblingSection(state, '3-1', allPublic, brewery) ?? '').split('\n').slice(2, -1);
    assert.match(
      lines[0] ?? '',
      new RegExp(
        `^1\\. acme/lib-core#7: open, merge first \\(this pull request waits for its merge, ${issueRef(4)}: Add the cli report waits for its merge\\)\\.$`,
      ),
    );
    assert.match(
      lines[1] ?? '',
      /^2\. This pull request, in acme\/web: merge after acme\/lib-core#7 merges\.$/,
    );
  });

  it('names a sub-order whose plan entry is missing by its Brewery issue alone', () => {
    const state = fold([...decomposed, ...opened('2-1', libPull)]);
    const lines = (siblingSection(state, '2-1', allPublic, brewery) ?? '').split('\n').slice(2, -1);
    assert.match(
      lines[0] ?? '',
      new RegExp(`merge first \\(${issueRef(3)} waits for its release\\)\\.$`),
    );
    assert.match(lines[1] ?? '', new RegExp(`^2\\. ${issueRef(3)}: not opened yet, `));
  });

  it('leaves out a title that looks like a secret, as the plan comment does', () => {
    const token = ['ghp', 'A1b2'.repeat(9)].join('_');
    const section =
      siblingSection(
        libBlocks([titles[0], `use ${token}`, titles[2]]),
        '2-1',
        allPublic,
        brewery,
      ) ?? '';
    assert.ok(!section.includes(token), section);
    assert.match(section, /\[left out: a text of step plan that looks like a secret\]/);
    assert.match(section, /Add the cli report/);
  });

  it('names a sibling by its link once its pull request opens, and the title goes', () => {
    const state = libBlocks(titles, [subOrderBatch(3), ...opened('3-1', webPull)]);
    const section = siblingSection(state, '2-1', allPublic, brewery) ?? '';
    assert.match(section, /^2\. acme\/web#12: open, merge after this pull request merges\./m);
    assert.doesNotMatch(section, /Add the web flag/);
    // The one still waiting is named by its issue and title.
    assert.match(
      section,
      new RegExp(`^3\\. ${issueRef(4)}: Add the cli report: not opened yet`, 'm'),
    );
  });

  it('writes the named line into the body of the pull request that exists, and the link once it opens', async () => {
    const waiting = libBlocks(titles);
    const { host, bodies } = fakeHost({
      [libPull]: openedBody('2-1', 2),
      [webPull]: openedBody('3-1', 3),
    });
    const effects = siblingEffects({ host, visibility: allPublic, brewery });
    const before = await pass(effects, waiting, ['2-1']);
    assert.match(
      bodies[libPull] ?? '',
      new RegExp(`${issueRef(3)}: Add the web flag: not opened yet`),
    );
    const opening = fold([subOrderBatch(3), ...opened('3-1', webPull)], before);
    await pass(effects, opening, ['2-1']);
    assert.doesNotMatch(bodies[libPull] ?? '', /Add the web flag/);
    assert.match(bodies[libPull] ?? '', /acme\/web#12: open/);
  });

  it('keeps the section within its room for many sub-orders with a title of the longest length', () => {
    const many = Array.from({ length: 60 }, (_, at) => ({
      id: `s${at}`,
      repo: `acme/repo${at}`,
      title: `${'t'.repeat(110)}${String(at).padStart(10, '0')}`,
    }));
    const state = fold([...approvedPlan(many, []), subOrderBatch(2)]);
    const section = siblingSection(state, '2-1', allPublic, brewery) ?? assert.fail('no section');
    assert.ok(section.length <= MAX_SIBLINGS, String(section.length));
    assert.match(
      section,
      /\nAnd \d+ more pull requests of this order\.\n<!-- foedrum:siblings -->$/,
    );
  });

  it('names a sub-order in a private repository by its place only, with no Brewery title: regression test', () => {
    const visibility = visibilityOf({ [lib]: 'public', [web]: 'private', [cli]: 'public' });
    const section = siblingSection(libBlocks(titles), '2-1', visibility, brewery) ?? '';
    assert.match(section, /pull request 2 \(in a private repository\)/);
    assert.doesNotMatch(section, /Add the web flag/);
  });

  it('names a sibling that has a pull request by its link, and no Brewery issue: regression test', () => {
    const state = libBlocks(titles, [
      subOrderBatch(3),
      ...opened('3-1', webPull),
      subOrderBatch(4),
      ...opened('4-1', cliPull),
    ]);
    const section = siblingSection(state, '2-1', allPublic, brewery) ?? '';
    assert.match(section, /acme\/web#12: open/);
    assert.match(section, /acme\/cli#5: open/);
    assert.doesNotMatch(section, /brewery/i);
  });
});
