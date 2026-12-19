// The ready set: the intake starts the sub-orders whose Brewery issues no open "blocked
// by" link holds and, for a `release` blocker of the plan, whose blocker was released after its
// merge, at their order's rank and in their plan's order. Recorded `order.decomposed` and
// `release.observed` events and a fake tracker, no network.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold } from '../../src/engine/fold.ts';
import {
  createIntake,
  type IntakeNotice,
  type IntakeOptions,
  type TargetTracker,
} from '../../src/engine/intake.ts';
import type { Blocker, PullRequestState, TargetIssue } from '../../src/engine/issue-claims.ts';
import { readySubOrders, releaseWaits } from '../../src/engine/ready-set.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { blockersNotRead } from '../helpers/blockers.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeGitHub } from '../helpers/fake-github.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { addedByAuthor } from '../helpers/labels-added.ts';

const brewery = 'alice/brewery';
const web = 'acme/web';
const lib = 'acme/lib-core';
const now = new Date('2026-10-26T12:00:00.000Z');
const routeBy = '2026-10-26T13:00:00.000Z';
/** `minutes` after 10:00 on the day of `now`. */
const at = (minutes: number): string => new Date(Date.UTC(2026, 9, 26, 10, minutes)).toISOString();
const pr = (n: number): string => `https://github.com/acme/web/pull/${n}`;
const recipes = fakeRecipes({ half: fakeRecipe({ steps: ['plan'] }) });

/** Order #1's batch 1-1. */
const ordered1 = eventBuilders['batch.ordered']({ batchId: '1-1', order: { issue: 1 }, routeBy });
/** The batches 2-1 and 3-1 of #2 and #3, sub-orders of 1-1. */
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
/** 2-1 On tap with its pull request 5. */
const onTap2 = eventBuilders['batch.on_tap']({ batchId: '2-1', pullRequests: [pr(5)] });
/** A release of `acme/lib-core`. */
const releasedLib = eventBuilders['release.observed']({
  repo: lib,
  package: 'lib-core',
  version: '2.4.0',
});

/**
 * An order whose batch decomposed it and waits On tap, so it holds no slot. `subOrders`: an issue
 * in `acme/web`, or an issue and its repository; `blocks`: [sub-order, blocked by, kind], `code` by
 * default.
 */
const started = (
  order: number,
  subOrders: readonly (number | readonly [number, string])[],
  blocks: readonly [number, number, ('code' | 'release')?][] = [],
): Event[] => [
  eventBuilders['batch.ordered']({ batchId: `${order}-1`, order: { issue: order }, routeBy }),
  eventBuilders['order.decomposed']({
    batchId: `${order}-1`,
    subOrders: subOrders.map((subOrder) =>
      typeof subOrder === 'number'
        ? { issue: subOrder, repo: web }
        : { issue: subOrder[0], repo: subOrder[1] },
    ),
    dependencies: blocks.map(([subOrder, blockedBy, kind = 'code']) => ({
      subOrder,
      blockedBy,
      kind,
    })),
  }),
  eventBuilders['batch.on_tap']({ batchId: `${order}-1`, pullRequests: [] }),
];

const ready = (...events: Event[]) => readySubOrders(fold(events));
const sub = (order: number, issue: number, parentBatchId = `${order}-1`) => ({
  order,
  issue,
  parentBatchId,
});

describe('readySubOrders', () => {
  it('is empty while no order was decomposed', () => {
    assert.deepStrictEqual(ready(ordered1), []);
  });

  it("holds a sub-order with no release blocker, under its order's latest batch, a code blocker its plan names left to its Brewery issue's links", () => {
    assert.deepStrictEqual(
      ready(
        ordered1,
        eventBuilders['order.decomposed']({
          batchId: '1-1',
          subOrders: [
            { issue: 2, repo: web },
            { issue: 3, repo: web },
          ],
          dependencies: [{ subOrder: 3, blockedBy: 2, kind: 'code' }],
        }),
      ),
      [sub(1, 2), sub(1, 3)],
    );
    assert.deepStrictEqual(
      ready(
        ordered1,
        eventBuilders['batch.ordered']({ batchId: '1-2', order: { issue: 1 }, routeBy }),
        eventBuilders['order.decomposed']({
          batchId: '1-2',
          subOrders: [{ issue: 2, repo: web }],
          dependencies: [],
        }),
      ),
      [sub(1, 2, '1-2')],
    );
  });

  it('holds a sub-order only while it has no batch, on tap or ended: regression test (ADR 0339)', () => {
    const split = [
      ordered1,
      eventBuilders['order.decomposed']({
        batchId: '1-1',
        subOrders: [{ issue: 2, repo: web }],
        dependencies: [],
      }),
    ];
    assert.deepStrictEqual(ready(...split), [sub(1, 2)]);
    const once = [...split, ordered2];
    assert.deepStrictEqual(ready(...once), []);
    assert.deepStrictEqual(
      ready(
        ...once,
        onTap2,
        eventBuilders['pull_request.ended']({
          batchId: '2-1',
          pullRequest: pr(5),
          state: 'closed',
        }),
      ),
      [],
    );
  });

  it("holds a sub-order blocked by a code blocker of its plan for no state of the blocker's pull request: its Brewery issue's links hold it", () => {
    const start = [
      ordered1,
      eventBuilders['order.decomposed']({
        batchId: '1-1',
        subOrders: [
          { issue: 2, repo: web },
          { issue: 3, repo: web },
        ],
        dependencies: [{ subOrder: 3, blockedBy: 2, kind: 'code' }],
      }),
      ordered2,
    ];
    // Brewing, On tap with its pull request open, and closed: not done, and #3 is ready all the same.
    assert.deepStrictEqual(ready(...start), [sub(1, 3)]);
    assert.deepStrictEqual(ready(...start, onTap2), [sub(1, 3)]);
    assert.deepStrictEqual(
      ready(
        ...start,
        onTap2,
        eventBuilders['pull_request.ended']({
          batchId: '2-1',
          pullRequest: pr(5),
          state: 'closed',
        }),
      ),
      [sub(1, 3)],
    );
    assert.deepStrictEqual(
      ready(
        ...start,
        onTap2,
        eventBuilders['pull_request.ended']({
          batchId: '2-1',
          pullRequest: pr(5),
          state: 'merged',
        }),
      ),
      [sub(1, 3)],
    );
  });

  it("readies a sub-order whose code blocker is in a bottle, whether or not the bottle's pull request merged", () => {
    const events = [
      ordered1,
      eventBuilders['order.decomposed']({
        batchId: '1-1',
        subOrders: [
          { issue: 2, repo: web },
          { issue: 3, repo: web },
          { issue: 4, repo: web },
        ],
        dependencies: [{ subOrder: 4, blockedBy: 2, kind: 'code' }],
      }),
      ordered2,
      ordered3,
      eventBuilders['bottle.opened']({
        bottleId: 'b1',
        repo: web,
        subOrders: [2, 3],
        pullRequest: pr(9),
      }),
      eventBuilders['batch.on_tap']({ batchId: '3-1', pullRequests: [pr(9)] }),
    ];
    assert.deepStrictEqual(ready(...events), [sub(1, 4)]);
    // Recorded on the batch of the other sub-order of the bottle.
    assert.deepStrictEqual(
      ready(
        ...events,
        eventBuilders['pull_request.ended']({
          batchId: '3-1',
          pullRequest: pr(9),
          state: 'merged',
        }),
      ),
      [sub(1, 4)],
    );
  });

  it('readies a sub-order whose code blocker is not in the bottle that merged', () => {
    assert.deepStrictEqual(
      ready(
        ordered1,
        eventBuilders['order.decomposed']({
          batchId: '1-1',
          subOrders: [
            { issue: 2, repo: web },
            { issue: 3, repo: web },
            { issue: 4, repo: web },
          ],
          dependencies: [{ subOrder: 4, blockedBy: 2, kind: 'code' }],
        }),
        ordered2,
        ordered3,
        eventBuilders['bottle.opened']({
          bottleId: 'b1',
          repo: web,
          subOrders: [3],
          pullRequest: pr(9),
        }),
        eventBuilders['batch.on_tap']({ batchId: '3-1', pullRequests: [pr(9)] }),
        eventBuilders['pull_request.ended']({
          batchId: '3-1',
          pullRequest: pr(9),
          state: 'merged',
        }),
      ),
      [sub(1, 4)],
    );
  });

  describe("a claimed order's sub-orders (ADR 0144)", () => {
    // Batch web-3 brews acme/web#3, whose order is the Brewery issue 20, and breaks it into 21 and 22.
    const claimedOrdered = eventBuilders['batch.ordered']({
      batchId: 'web-3',
      order: { issue: 3, repo: web },
      routeBy,
    });
    const opened = eventBuilders['effect.applied']({
      key: effectKey.encode({ batchId: 'web-3', effect: 'order.issue' }),
      result: 20,
    });
    const onTapWeb3 = eventBuilders['batch.on_tap']({ batchId: 'web-3', pullRequests: [] });
    const start = [
      claimedOrdered,
      opened,
      eventBuilders['order.decomposed']({
        batchId: 'web-3',
        subOrders: [
          { issue: 21, repo: web },
          { issue: 22, repo: web },
        ],
        dependencies: [{ subOrder: 22, blockedBy: 21, kind: 'code' }],
      }),
      onTapWeb3,
    ];
    const ordered21 = eventBuilders['batch.ordered']({
      batchId: '21-1',
      order: { issue: 21 },
      parentBatchId: 'web-3',
      routeBy,
    });
    const onTap21 = eventBuilders['batch.on_tap']({ batchId: '21-1', pullRequests: [pr(5)] });
    const claimedSub = (issue: number) => sub(20, issue, 'web-3');

    it("holds a sub-order, its plan's code blocker left to its Brewery issue's links, at the claimed order's Brewery issue and under its batch", () => {
      assert.deepStrictEqual(ready(...start), [claimedSub(21), claimedSub(22)]);
    });

    it("holds a claimed order's sub-order with a code blocker of its plan for no state of the blocker's pull request", () => {
      const brewing = [...start, ordered21];
      assert.deepStrictEqual(ready(...brewing), [claimedSub(22)]);
      assert.deepStrictEqual(ready(...brewing, onTap21), [claimedSub(22)]);
      assert.deepStrictEqual(
        ready(
          ...brewing,
          onTap21,
          eventBuilders['pull_request.ended']({
            batchId: '21-1',
            pullRequest: pr(5),
            state: 'closed',
          }),
        ),
        [claimedSub(22)],
      );
      assert.deepStrictEqual(
        ready(
          ...brewing,
          onTap21,
          eventBuilders['pull_request.ended']({
            batchId: '21-1',
            pullRequest: pr(5),
            state: 'merged',
          }),
        ),
        [claimedSub(22)],
      );
    });

    it("keeps the sub-orders of a Brewery order of the target issue's number apart from the claimed order's", () => {
      // Brewery order 3 is split into 4; the claimed acme/web#3, whose order is 20, into 21 and 22.
      const both = [
        ...start,
        eventBuilders['batch.ordered']({ batchId: '3-1', order: { issue: 3 }, routeBy }),
        eventBuilders['order.decomposed']({
          batchId: '3-1',
          subOrders: [{ issue: 4, repo: web }],
          dependencies: [],
        }),
        eventBuilders['batch.on_tap']({ batchId: '3-1', pullRequests: [] }),
      ];
      const byIssue = (one: { issue: number }, other: { issue: number }) => one.issue - other.issue;
      assert.deepStrictEqual(ready(...both).sort(byIssue), [
        sub(3, 4),
        claimedSub(21),
        claimedSub(22),
      ]);
    });

    it('holds a sub-order blocked by a release only once its repository was released after the merge', () => {
      const waiting = [
        claimedOrdered,
        opened,
        eventBuilders['order.decomposed']({
          batchId: 'web-3',
          subOrders: [
            { issue: 21, repo: lib },
            { issue: 22, repo: web },
          ],
          dependencies: [{ subOrder: 22, blockedBy: 21, kind: 'release' }],
        }),
        onTapWeb3,
        ordered21,
        onTap21,
      ];
      const merged = eventBuilders['pull_request.ended']({
        batchId: '21-1',
        pullRequest: pr(5),
        state: 'merged',
      });
      assert.deepStrictEqual(ready(...waiting, releasedLib, merged), []);
      assert.deepStrictEqual(ready(...waiting, merged, releasedLib), [claimedSub(22)]);
    });
  });

  describe('blocked by a release (ADR 0216)', () => {
    /** #3 waits for a release of #2's repository, `acme/lib-core`; #2's batch is On tap. */
    const start = [
      ordered1,
      eventBuilders['order.decomposed']({
        batchId: '1-1',
        subOrders: [
          { issue: 2, repo: lib },
          { issue: 3, repo: web },
        ],
        dependencies: [{ subOrder: 3, blockedBy: 2, kind: 'release' }],
      }),
      ordered2,
      onTap2,
    ];
    const merged = eventBuilders['pull_request.ended']({
      batchId: '2-1',
      pullRequest: pr(5),
      state: 'merged',
    });

    it('holds the sub-order only once its blocker merged and its repository was released after', () => {
      assert.deepStrictEqual(ready(...start), []);
      assert.deepStrictEqual(ready(...start, releasedLib), []);
      assert.deepStrictEqual(ready(...start, merged), []);
      assert.deepStrictEqual(ready(...start, merged, releasedLib), [sub(1, 3)]);
    });

    it('never counts a release recorded before the merge, and counts a later one', () => {
      assert.deepStrictEqual(ready(...start, releasedLib, merged), []);
      assert.deepStrictEqual(
        ready(
          ...start,
          releasedLib,
          merged,
          eventBuilders['release.observed']({ repo: lib, package: 'lib-core', version: '2.5.0' }),
        ),
        [sub(1, 3)],
      );
    });

    it("counts a release of the blocker's repository in any case, never one of another repository", () => {
      assert.deepStrictEqual(
        ready(
          ...start,
          merged,
          eventBuilders['release.observed']({ repo: web, package: 'lib-core', version: '2.4.0' }),
        ),
        [],
      );
      assert.deepStrictEqual(
        ready(
          ...start,
          merged,
          eventBuilders['release.observed']({
            repo: 'Acme/Lib-Core',
            package: 'lib-core',
            version: '2.4.0',
          }),
        ),
        [sub(1, 3)],
      );
    });

    it('counts a release of a repository the breakdown names in another case', () => {
      const named = [
        ordered1,
        eventBuilders['order.decomposed']({
          batchId: '1-1',
          subOrders: [
            { issue: 2, repo: 'Acme/Lib-Core' },
            { issue: 3, repo: web },
          ],
          dependencies: [{ subOrder: 3, blockedBy: 2, kind: 'release' }],
        }),
        ordered2,
        onTap2,
      ];
      assert.deepStrictEqual(ready(...named, merged, releasedLib), [sub(1, 3)]);
    });

    it('never holds the sub-order once its blocker closed its pull request, released or not', () => {
      assert.deepStrictEqual(
        ready(
          ...start,
          eventBuilders['pull_request.ended']({
            batchId: '2-1',
            pullRequest: pr(5),
            state: 'closed',
          }),
          releasedLib,
        ),
        [],
      );
    });

    it("holds a sub-order whose blocker is in a bottle released after the bottle's merge", () => {
      const bottled = [
        ordered1,
        eventBuilders['order.decomposed']({
          batchId: '1-1',
          subOrders: [
            { issue: 2, repo: lib },
            { issue: 3, repo: lib },
            { issue: 4, repo: web },
          ],
          dependencies: [{ subOrder: 4, blockedBy: 2, kind: 'release' }],
        }),
        ordered2,
        ordered3,
        eventBuilders['bottle.opened']({
          bottleId: 'b1',
          repo: lib,
          subOrders: [2, 3],
          pullRequest: pr(9),
        }),
        eventBuilders['batch.on_tap']({ batchId: '3-1', pullRequests: [pr(9)] }),
      ];
      const bottleMerged = eventBuilders['pull_request.ended']({
        batchId: '3-1',
        pullRequest: pr(9),
        state: 'merged',
      });
      assert.deepStrictEqual(ready(...bottled, releasedLib, bottleMerged), []);
      assert.deepStrictEqual(ready(...bottled, bottleMerged, releasedLib), [sub(1, 4)]);
    });

    it("counts a bottle's first recorded merge, when each batch it bottles records it", () => {
      const bottled = [
        ordered1,
        eventBuilders['order.decomposed']({
          batchId: '1-1',
          subOrders: [
            { issue: 2, repo: lib },
            { issue: 3, repo: lib },
            { issue: 4, repo: web },
          ],
          dependencies: [{ subOrder: 4, blockedBy: 2, kind: 'release' }],
        }),
        ordered2,
        ordered3,
        eventBuilders['bottle.opened']({
          bottleId: 'b1',
          repo: lib,
          subOrders: [2, 3],
          pullRequest: pr(9),
        }),
        eventBuilders['batch.on_tap']({ batchId: '2-1', pullRequests: [pr(9)] }),
        eventBuilders['batch.on_tap']({ batchId: '3-1', pullRequests: [pr(9)] }),
      ];
      // The release came after the bottle's merge, though one batch recorded that merge later.
      assert.deepStrictEqual(
        ready(
          ...bottled,
          eventBuilders['pull_request.ended']({
            batchId: '3-1',
            pullRequest: pr(9),
            state: 'merged',
          }),
          releasedLib,
          eventBuilders['pull_request.ended']({
            batchId: '2-1',
            pullRequest: pr(9),
            state: 'merged',
          }),
        ),
        [sub(1, 4)],
      );
    });

    it('holds a sub-order whose release blocker is in a bottle whose pull request closed, and readies one with a code blocker there', () => {
      const bottled = (kind: 'code' | 'release'): Event[] => [
        ordered1,
        eventBuilders['order.decomposed']({
          batchId: '1-1',
          subOrders: [
            { issue: 2, repo: lib },
            { issue: 3, repo: lib },
            { issue: 4, repo: web },
          ],
          dependencies: [{ subOrder: 4, blockedBy: 2, kind }],
        }),
        ordered2,
        ordered3,
        eventBuilders['bottle.opened']({
          bottleId: 'b1',
          repo: lib,
          subOrders: [2, 3],
          pullRequest: pr(9),
        }),
        eventBuilders['batch.on_tap']({ batchId: '3-1', pullRequests: [pr(9)] }),
        eventBuilders['pull_request.ended']({
          batchId: '3-1',
          pullRequest: pr(9),
          state: 'closed',
        }),
        releasedLib,
      ];
      assert.deepStrictEqual(ready(...bottled('code')), [sub(1, 4)]);
      assert.deepStrictEqual(ready(...bottled('release')), []);
    });

    it("holds a sub-order blocked by a code and a release blocker only for the release, the code one left to its Brewery issue's links", () => {
      const both = [
        ordered1,
        eventBuilders['order.decomposed']({
          batchId: '1-1',
          subOrders: [
            { issue: 2, repo: lib },
            { issue: 3, repo: web },
            { issue: 4, repo: web },
          ],
          dependencies: [
            { subOrder: 4, blockedBy: 2, kind: 'release' },
            { subOrder: 4, blockedBy: 3, kind: 'code' },
          ],
        }),
        ordered2,
        onTap2,
        ordered3,
        eventBuilders['batch.on_tap']({ batchId: '3-1', pullRequests: [pr(6)] }),
      ];
      const codeMerged = eventBuilders['pull_request.ended']({
        batchId: '3-1',
        pullRequest: pr(6),
        state: 'merged',
      });
      assert.deepStrictEqual(ready(...both, merged, releasedLib), [sub(1, 4)]);
      assert.deepStrictEqual(ready(...both, codeMerged, merged), []);
      assert.deepStrictEqual(ready(...both, codeMerged, merged, releasedLib), [sub(1, 4)]);
    });
  });

  it("goes by order number, each order's sub-orders in its plan's order", () => {
    assert.deepStrictEqual(
      ready(
        eventBuilders['batch.ordered']({ batchId: '10-1', order: { issue: 10 }, routeBy }),
        eventBuilders['order.decomposed']({
          batchId: '10-1',
          subOrders: [
            { issue: 12, repo: web },
            { issue: 11, repo: web },
          ],
          dependencies: [],
        }),
        ordered1,
        eventBuilders['order.decomposed']({
          batchId: '1-1',
          subOrders: [
            { issue: 4, repo: web },
            { issue: 2, repo: web },
            { issue: 3, repo: web },
          ],
          dependencies: [],
        }),
      ),
      [sub(1, 4), sub(1, 2), sub(1, 3), sub(10, 12, '10-1'), sub(10, 11, '10-1')],
    );
  });

  it('leaves out a sub-order with a batch, and one a later breakdown cancelled', () => {
    assert.deepStrictEqual(
      ready(
        ordered1,
        eventBuilders['order.decomposed']({
          batchId: '1-1',
          subOrders: [
            { issue: 2, repo: web },
            { issue: 3, repo: web },
            { issue: 4, repo: web },
          ],
          dependencies: [],
        }),
        ordered2,
        eventBuilders['order.decomposed']({
          batchId: '1-1',
          subOrders: [
            { issue: 2, repo: web },
            { issue: 4, repo: web },
          ],
          dependencies: [],
        }),
      ),
      [sub(1, 4)],
    );
  });

  it('leaves out the sub-orders of a paused order, and of an order whose latest batch was cancelled', () => {
    const base = [
      ordered1,
      eventBuilders['order.decomposed']({
        batchId: '1-1',
        subOrders: [{ issue: 2, repo: web }],
        dependencies: [],
      }),
      eventBuilders['batch.ordered']({ batchId: '5-1', order: { issue: 5 }, routeBy }),
      eventBuilders['order.decomposed']({
        batchId: '5-1',
        subOrders: [{ issue: 6, repo: web }],
        dependencies: [],
      }),
    ];
    const paused = eventBuilders['order.paused']({
      order: { issue: 1 },
      by: 'ada',
      via: 'terminal',
    });
    assert.deepStrictEqual(ready(...base, paused), [sub(5, 6)]);
    const cancelled = eventBuilders['batch.cancelled']({
      at: '2026-10-15T12:00:00.000Z',
      batchId: '5-1',
      by: 'ada',
      via: 'terminal',
    });
    assert.deepStrictEqual(ready(...base, cancelled), [sub(1, 2)]);
  });

  it('leaves out the sub-orders of an order stopped while a batch of it is still Stuck (ADR 0205)', () => {
    const stopped = { kind: 'stopped', stepId: 'plan', by: 'ada', via: 'terminal' } as const;
    const stopped2 = eventBuilders['batch.stuck']({
      at: '2026-10-15T12:00:00.000Z',
      batchId: '2-1',
      reason: stopped,
      options: ['retry'],
      remindAt: routeBy,
    });
    const routing2 = eventBuilders['batch.stuck']({
      at: '2026-10-15T12:00:00.000Z',
      batchId: '2-1',
      reason: { kind: 'routing', deadlineAt: routeBy },
      options: ['retry'],
      remindAt: routeBy,
    });
    const stopped5 = eventBuilders['batch.stuck']({
      at: '2026-10-15T12:00:00.000Z',
      batchId: '5-1',
      reason: stopped,
      options: ['retry'],
      remindAt: routeBy,
    });
    const base = [
      ordered1,
      eventBuilders['order.decomposed']({
        batchId: '1-1',
        subOrders: [
          { issue: 2, repo: web },
          { issue: 3, repo: web },
        ],
        dependencies: [],
      }),
      ordered2,
      eventBuilders['batch.ordered']({ batchId: '5-1', order: { issue: 5 }, routeBy }),
      eventBuilders['order.decomposed']({
        batchId: '5-1',
        subOrders: [{ issue: 6, repo: web }],
        dependencies: [],
      }),
    ];
    // A sub-order's batch stopped holds its order; Stuck for another reason does not.
    assert.deepStrictEqual(ready(...base, stopped2), [sub(5, 6)]);
    assert.deepStrictEqual(ready(...base, routing2), [sub(1, 3), sub(5, 6)]);
    // The order's own batch stopped holds it too, until a retry moves it on.
    assert.deepStrictEqual(ready(...base, stopped5), [sub(1, 3)]);
    assert.deepStrictEqual(
      ready(
        ...base,
        stopped5,
        eventBuilders['step.scheduled']({
          batchId: '5-1',
          stepId: 'plan',
          attempt: 1,
          deadlineAt: routeBy,
          retry: true,
        }),
      ),
      [sub(1, 3), sub(5, 6)],
    );
  });
});

describe('releaseWaits (ADR 0223)', () => {
  const waits = (...events: Event[]) => releaseWaits(fold(events));
  /** #3 waits for a release of #2's repository, `acme/lib-core`; #2's batch is On tap. */
  const start = [...started(1, [[2, lib], 3], [[3, 2, 'release']]), ordered2, onTap2];
  const merged = eventBuilders['pull_request.ended']({
    batchId: '2-1',
    pullRequest: pr(5),
    state: 'merged',
  });

  it('gives the repository of a merged release blocker not yet released, with its merges', () => {
    assert.deepStrictEqual(waits(...start, merged), [{ repo: lib, blockers: [[pr(5)]] }]);
    // A release before the merge does not count, so it still waits.
    assert.deepStrictEqual(waits(...start, releasedLib, merged), [
      { repo: lib, blockers: [[pr(5)]] },
    ]);
  });

  it('gives nothing for a code blocker, a blocker not merged or closed, or one released', () => {
    assert.deepStrictEqual(waits(...started(1, [[2, lib], 3], [[3, 2]])), []);
    const code = [...started(1, [[2, lib], 3], [[3, 2]]), ordered2];
    assert.deepStrictEqual(waits(...code, onTap2, merged), []);
    assert.deepStrictEqual(waits(...start), []);
    assert.deepStrictEqual(
      waits(
        ...start,
        eventBuilders['pull_request.ended']({
          batchId: '2-1',
          pullRequest: pr(5),
          state: 'closed',
        }),
      ),
      [],
    );
    assert.deepStrictEqual(
      waits(
        ...start,
        merged,
        eventBuilders['release.observed']({
          repo: 'Acme/Lib-Core',
          package: 'lib-core',
          version: '2.4.0',
        }),
      ),
      [],
    );
  });

  it('gives nothing once the sub-order it blocks has a batch', () => {
    assert.deepStrictEqual(waits(...start, merged, ordered3), []);
  });

  it('passes over a cancelled order, and reads a paused one', () => {
    const cancelled = eventBuilders['batch.cancelled']({
      at: '2026-10-15T12:00:00.000Z',
      batchId: '1-1',
      by: 'ada',
      via: 'terminal',
    });
    assert.deepStrictEqual(waits(...start, merged, cancelled), []);
    const paused = eventBuilders['order.paused']({
      order: { issue: 1 },
      by: 'ada',
      via: 'terminal',
    });
    assert.deepStrictEqual(waits(...start, merged, paused), [{ repo: lib, blockers: [[pr(5)]] }]);
  });

  it('groups the blockers of one repository in any case, each once, spelled as first named', () => {
    const events = [
      ...started(
        1,
        [[2, 'Acme/Lib-Core'], [4, lib], 3, 5, [6, web], 7],
        [
          [3, 2, 'release'],
          [5, 2, 'release'],
          [5, 4, 'release'],
          [7, 6, 'release'],
        ],
      ),
      ordered2,
      onTap2,
      merged,
      eventBuilders['batch.ordered']({
        batchId: '4-1',
        order: { issue: 4 },
        parentBatchId: '1-1',
        routeBy,
      }),
      eventBuilders['batch.on_tap']({ batchId: '4-1', pullRequests: [pr(8)] }),
      eventBuilders['pull_request.ended']({ batchId: '4-1', pullRequest: pr(8), state: 'merged' }),
      eventBuilders['batch.ordered']({
        batchId: '6-1',
        order: { issue: 6 },
        parentBatchId: '1-1',
        routeBy,
      }),
      eventBuilders['batch.on_tap']({ batchId: '6-1', pullRequests: [pr(9)] }),
      eventBuilders['pull_request.ended']({ batchId: '6-1', pullRequest: pr(9), state: 'merged' }),
    ];
    assert.deepStrictEqual(waits(...events), [
      { repo: 'Acme/Lib-Core', blockers: [[pr(5)], [pr(8)]] },
      { repo: web, blockers: [[pr(9)]] },
    ]);
  });

  it('goes by order number, the repository spelled as the lowest order names it (review of #578)', () => {
    const blocked = (order: number, repo: string, n: number): Event[] => [
      eventBuilders['batch.ordered']({ batchId: `${order}-1`, order: { issue: order }, routeBy }),
      eventBuilders['order.decomposed']({
        batchId: `${order}-1`,
        subOrders: [
          { issue: order + 1, repo },
          { issue: order + 2, repo: web },
        ],
        dependencies: [{ subOrder: order + 2, blockedBy: order + 1, kind: 'release' }],
      }),
      eventBuilders['batch.on_tap']({ batchId: `${order}-1`, pullRequests: [] }),
      eventBuilders['batch.ordered']({
        batchId: `${order + 1}-1`,
        order: { issue: order + 1 },
        parentBatchId: `${order}-1`,
        routeBy,
      }),
      eventBuilders['batch.on_tap']({ batchId: `${order + 1}-1`, pullRequests: [pr(n)] }),
      eventBuilders['pull_request.ended']({
        batchId: `${order + 1}-1`,
        pullRequest: pr(n),
        state: 'merged',
      }),
    ];
    // Order #7 is folded first, and spells the repository otherwise.
    assert.deepStrictEqual(waits(...blocked(7, 'Acme/Lib-Core', 9), ...blocked(1, lib, 5)), [
      { repo: lib, blockers: [[pr(5)], [pr(9)]] },
    ]);
  });

  it("gives a blocker's bottle by its pull request", () => {
    const bottled = [
      ...started(1, [[2, lib], [3, lib], 4], [[4, 2, 'release']]),
      ordered2,
      ordered3,
      eventBuilders['bottle.opened']({
        bottleId: 'b1',
        repo: lib,
        subOrders: [2, 3],
        pullRequest: pr(9),
      }),
      eventBuilders['batch.on_tap']({ batchId: '3-1', pullRequests: [pr(9)] }),
      eventBuilders['pull_request.ended']({ batchId: '3-1', pullRequest: pr(9), state: 'merged' }),
    ];
    assert.deepStrictEqual(waits(...bottled), [{ repo: lib, blockers: [[pr(9)]] }]);
  });
});

describe("a person's entry that waits for a branch (issue #1940)", () => {
  /** #3 is a person's entry, touching only `.claude/`, that waits for the branch of #2, in `repo`. */
  const decomposedOn = (repo = web): Event[] => [
    ordered1,
    eventBuilders['order.decomposed']({
      batchId: '1-1',
      subOrders: [
        { issue: 2, repo },
        { issue: 3, repo: web, touches: ['.claude/rules/demo.md'] },
      ],
      dependencies: [{ subOrder: 3, blockedBy: 2, kind: 'branch' }],
    }),
  ];
  const merged = eventBuilders['pull_request.ended']({
    batchId: '2-1',
    pullRequest: pr(5),
    state: 'merged',
  });

  it('is never ready, while its blocker is, and not once the blocker has merged', () => {
    const branch = decomposedOn();
    assert.deepStrictEqual(ready(...branch), [sub(1, 2)]);
    assert.deepStrictEqual(ready(...branch, ordered2, onTap2), []);
    assert.deepStrictEqual(ready(...branch, ordered2, onTap2, merged), []);
  });

  it('adds no release wait, where a brewed sub-order waiting for a release in the same state adds one', () => {
    const start = [ordered2, onTap2, merged];
    assert.deepStrictEqual(releaseWaits(fold([...decomposedOn(lib), ...start])), []);
    const brewed = started(1, [[2, lib], 3], [[3, 2, 'release']]);
    assert.deepStrictEqual(releaseWaits(fold([...brewed, ...start])), [
      { repo: lib, blockers: [[pr(5)]] },
    ]);
  });
});

describe('the intake starts ready sub-orders (ADR 0211)', () => {
  let store: EventStore;
  let log: CommandLog;
  let notices: IntakeNotice[];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    notices = [];
  });
  afterEach(() => store.close());

  /** The log of `events`, as a driver would have recorded them. */
  const recorded = (...events: Event[]): void => {
    store.withTransaction((tx) => {
      for (const event of events) tx.append(event);
    });
    log = createCommandLog({ store, recipes });
  };
  const issue = (number: number, created: string, fields: Partial<TargetIssue> = {}) => ({
    number,
    state: 'open' as const,
    pullRequest: false,
    labels: ['recipe:half'],
    milestone: undefined,
    assignees: [],
    author: 'alice',
    created,
    blockedBy: 0,
    ...fields,
  });
  /** `links`: what GitHub lists as blocking each Brewery issue, which a listing counts as open. */
  const tracker = (
    listed: readonly TargetIssue[],
    pullRequests: Record<string, PullRequestState> = {},
    links: Record<number, Blocker[]> = {},
  ): TargetTracker => ({
    issues: async (repo) => (repo === brewery ? listed : []),
    pullRequest: async (url) => pullRequests[url] ?? 'open',
    labelsAdded: addedByAuthor(() => []),
    blockers: async (repo, number) => {
      const found = links[number];
      return found ?? blockersNotRead(repo, number);
    },
  });
  const poll = (listed: TargetTracker, options: Partial<IntakeOptions> = {}) =>
    createIntake({
      log,
      brewery,
      tracker: listed,
      claims: fakeGitHub().host,
      claimant: { brewery, login: 'alice' },
      authors: ['alice'],
      repositories: [],
      capacity: 5,
      clock: () => now,
      report: (notice) => notices.push(notice),
      ...options,
    }).poll();
  const newBatches = (before: readonly string[]) =>
    [...log.state().batches.values()]
      .filter(({ id }) => !before.includes(id))
      .map(({ id, parentBatchId }) => `${id} under ${parentBatchId ?? 'none'}`);

  it("orders a sub-order whose Brewery issue is blocked by no open issue under its order's batch, and routes it by its label, though its plan names a blocker not done", async () => {
    recorded(...started(1, [2, 3], [[3, 2]]));
    await poll(tracker([issue(1, at(0)), issue(2, at(1)), issue(3, at(2))]));
    assert.deepStrictEqual(newBatches(['1-1']), ['2-1 under 1-1', '3-1 under 1-1']);
    assert.equal(log.state().batches.get('2-1')?.recipe?.name, 'half');
    assert.equal(log.state().batches.get('3-1')?.recipe?.name, 'half');
    assert.deepStrictEqual(
      notices.filter(({ kind }) => kind === 'ordered'),
      [
        { kind: 'ordered', repo: brewery, issue: 2, batchId: '2-1' },
        { kind: 'ordered', repo: brewery, issue: 3, batchId: '3-1' },
      ],
    );
  });

  it("orders a blocked sub-order in the first pass after the link to its blocker closed, though the blocker's merge is not recorded", async () => {
    recorded(...started(1, [2, 3], [[3, 2]]), ordered2, onTap2);
    const open = { repo: brewery, number: 2, state: 'open' } as const;
    const pullRequests: Record<string, PullRequestState> = { [pr(5)]: 'open' };
    await poll(
      tracker([issue(1, at(0)), issue(2, at(1)), issue(3, at(2), { blockedBy: 1 })], pullRequests, {
        3: [open],
      }),
    );
    assert.deepStrictEqual(newBatches(['1-1', '2-1']), []);
    await poll(tracker([issue(1, at(0)), issue(2, at(1)), issue(3, at(2))], pullRequests));
    assert.deepStrictEqual(newBatches(['1-1', '2-1']), ['3-1 under 1-1']);
  });

  it('orders a sub-order blocked by a release in the first pass after the release is recorded (ADR 0216)', async () => {
    const blocked = [
      ...started(1, [[2, lib], 3], [[3, 2, 'release']]),
      ordered2,
      onTap2,
      eventBuilders['pull_request.ended']({ batchId: '2-1', pullRequest: pr(5), state: 'merged' }),
    ];
    const listed = tracker([issue(1, at(0)), issue(2, at(1)), issue(3, at(2))]);
    recorded(...blocked);
    await poll(listed);
    assert.deepStrictEqual(newBatches(['1-1', '2-1']), []);
    recorded(releasedLib);
    await poll(listed);
    assert.deepStrictEqual(newBatches(['1-1', '2-1']), ['3-1 under 1-1']);
  });

  it('never orders a sub-order whose blocker closed its pull request, or is only On tap', async () => {
    recorded(
      ...started(
        1,
        [2, 3, 4, 5],
        [
          [3, 2],
          [5, 4],
        ],
      ),
      ordered2,
      onTap2,
      eventBuilders['batch.ordered']({
        batchId: '4-1',
        order: { issue: 4 },
        parentBatchId: '1-1',
        routeBy,
      }),
      eventBuilders['batch.on_tap']({ batchId: '4-1', pullRequests: [pr(6)] }),
    );
    const listed = [1, 2, 3, 4, 5].map((n) =>
      issue(n, at(n), n === 3 || n === 5 ? { blockedBy: 1 } : {}),
    );
    const open = (number: number) => [{ repo: brewery, number, state: 'open' } as const];
    await poll(tracker(listed, { [pr(5)]: 'closed', [pr(6)]: 'open' }, { 3: open(2), 5: open(4) }));
    assert.deepStrictEqual(newBatches(['1-1', '2-1', '4-1']), []);
  });

  it('orders the ready sub-orders of two orders in rank order, and of one order in its plan order', async () => {
    recorded(...started(1, [3, 2]), ...started(10, [11]));
    const listed = [
      issue(10, at(0)),
      issue(1, at(5)),
      issue(2, at(6)),
      issue(3, at(7)),
      issue(11, at(8)),
    ];
    await poll(tracker(listed), { capacity: 2 });
    // #10 arrived first: its sub-order goes first, then #1's first in its plan.
    assert.deepStrictEqual(newBatches(['1-1', '10-1']), ['11-1 under 10-1', '3-1 under 1-1']);
  });

  it('orders the sub-orders of an order ranked first ahead of an older order', async () => {
    recorded(
      ...started(1, [2]),
      ...started(10, [11]),
      eventBuilders['order.ranked']({
        order: { issue: 1 },
        place: { kind: 'first' },
        by: 'ada',
        via: 'terminal',
      }),
    );
    const listed = [issue(10, at(0)), issue(1, at(5)), issue(2, at(6)), issue(11, at(8))];
    await poll(tracker(listed), { capacity: 1 });
    assert.deepStrictEqual(newBatches(['1-1', '10-1']), ['2-1 under 1-1']);
  });

  it("puts a started order's next sub-order ahead of a new order of the same place, and behind a higher-ranked one", async () => {
    recorded(...started(5, [6]));
    // #1 is new and arrived in the same second as #5; a number would put it first.
    await poll(tracker([issue(1, at(3)), issue(5, at(3)), issue(6, at(4))]), { capacity: 1 });
    assert.deepStrictEqual(newBatches(['5-1']), ['6-1 under 5-1']);

    store.close();
    store = openSqliteEventStore(':memory:');
    recorded(...started(5, [6]));
    await poll(tracker([issue(1, at(2)), issue(5, at(3)), issue(6, at(4))]), { capacity: 1 });
    assert.deepStrictEqual(newBatches(['5-1']), ['1-1 under none']);
  });

  it('never orders a sub-order whose issue is closed or unlisted, nor one of an order the pass did not list', async () => {
    recorded(...started(1, [2, 3]), ...started(10, [11]));
    await poll(tracker([issue(1, at(0)), issue(2, at(1), { state: 'closed' }), issue(11, at(3))]));
    assert.deepStrictEqual(newBatches(['1-1', '10-1']), []);
  });

  it('never orders the sub-orders of a paused order, nor any under pause --all', async () => {
    recorded(
      ...started(1, [2]),
      ...started(10, [11]),
      eventBuilders['order.paused']({ order: { issue: 1 }, by: 'ada', via: 'terminal' }),
    );
    const listed = [issue(1, at(0)), issue(2, at(1)), issue(10, at(2)), issue(11, at(3))];
    await poll(tracker(listed));
    assert.deepStrictEqual(newBatches(['1-1', '10-1']), ['11-1 under 10-1']);

    store.close();
    store = openSqliteEventStore(':memory:');
    recorded(...started(1, [2]), eventBuilders['order.paused']({ by: 'ada', via: 'terminal' }));
    await poll(tracker(listed));
    assert.deepStrictEqual(newBatches(['1-1']), []);
  });

  it('never orders a sub-order labelled needs-refinement, even with a recipe label, until the label goes (ADR 0285)', async () => {
    recorded(...started(1, [2, 3]));
    const marked = issue(2, at(1), { labels: ['recipe:half', 'needs-refinement'] });
    await poll(tracker([issue(1, at(0)), marked, issue(3, at(2))]));
    assert.deepStrictEqual(newBatches(['1-1']), ['3-1 under 1-1']);
    await poll(tracker([issue(1, at(0)), issue(2, at(1)), issue(3, at(2))]));
    assert.deepStrictEqual(newBatches(['1-1', '3-1']), ['2-1 under 1-1']);
  });

  it('never orders a sub-order labelled needs-refinement and with no recipe label, as a stocktake files its orders, while the other sub-orders are ordered (ADR 1881b): regression test', async () => {
    recorded(...started(1, [2, 3]));
    const filed = issue(2, at(1), { labels: ['foedrum:sub-order', 'needs-refinement'] });
    await poll(tracker([issue(1, at(0)), filed, issue(3, at(2))]));
    assert.deepStrictEqual(newBatches(['1-1']), ['3-1 under 1-1']);
  });

  it("records on a sub-order's batch the plan entry it was opened from (ADR 0285)", async () => {
    recorded(
      ordered1,
      eventBuilders['order.decomposed']({
        batchId: '1-1',
        subOrders: [
          { issue: 2, repo: web, entry: 'api' },
          { issue: 3, repo: web, entry: 'ui' },
        ],
        dependencies: [],
        plan: { stepId: 'plan', attempt: 2 },
      }),
      eventBuilders['batch.on_tap']({ batchId: '1-1', pullRequests: [] }),
    );
    await poll(tracker([issue(1, at(0)), issue(2, at(1)), issue(3, at(2))]));
    assert.deepStrictEqual(log.state().batches.get('3-1')?.plan, {
      batchId: '1-1',
      stepId: 'plan',
      attempt: 2,
      entry: 'ui',
    });
    assert.deepStrictEqual(log.state().batches.get('2-1')?.plan?.entry, 'api');
    assert.equal(log.state().batches.get('1-1')?.plan, undefined);
  });

  it('never orders a sub-order that a later breakdown cancelled', async () => {
    recorded(
      ...started(1, [2, 3]),
      eventBuilders['order.decomposed']({
        batchId: '1-1',
        subOrders: [{ issue: 3, repo: web }],
        dependencies: [],
      }),
    );
    await poll(tracker([issue(1, at(0)), issue(2, at(1)), issue(3, at(2))]));
    assert.deepStrictEqual(newBatches(['1-1']), ['3-1 under 1-1']);
  });
});
