// How long what a person decided on an order stands, and which commits a rewind of the Barkeeper is
// measured against. Through runCli on an in-memory event store: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runCli } from '../../src/cli/run.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { append, eventsOf } from '../helpers/barkeeper.ts';
import {
  accepts,
  at,
  attemptEvents,
  BREW_TIP,
  barkeeper,
  decisions,
  fail,
  history,
  issue,
  PERSON,
  PLAN_TIP,
  ran,
  recipes,
  refuses,
  resolveRewindCommits,
  rewindTo,
  storeOf,
  TIP,
} from '../helpers/barkeeper-stands.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders, proofChosenEvent, recipeChosenBy } from '../helpers/events.ts';

const pullRequest = 'https://github.com/acme/api/pull/7';

const sub = (issueNumber: number, more: Record<string, unknown> = {}) => ({
  issue: issueNumber,
  repo: 'acme/api',
  ...more,
});

const onTap = (batchId = 'b1', pullRequests: string[] = []): Event =>
  eventBuilders['batch.on_tap']({ batchId, pullRequests });

/** `b1` with order 100 ranked, then split into `subOrders`, its plan signed off and on tap. */
const split = (subOrders: ReturnType<typeof sub>[]): EventStore => {
  const store = storeOf();
  decisions.ranked(store);
  append(store, [eventBuilders['order.decomposed']({ subOrders }), onTap()]);
  return store;
};

/** The batch `b2` that brews sub-order 101, on tap with its pull request. */
const brewing = (store: EventStore): void => {
  append(store, [
    eventBuilders['batch.ordered']({
      batchId: 'b2',
      order: { issue: 101 },
      parentBatchId: 'b1',
      routeBy: at,
    }),
    onTap('b2', [pullRequest]),
  ]);
};

const merge = (store: EventStore): void => {
  append(store, [eventBuilders['pull_request.ended']({ batchId: 'b2', pullRequest })]);
};

const byHand = (store: EventStore, type: 'sub_order.merged' | 'sub_order.dropped'): void => {
  append(store, [eventBuilders[type]({ issue: 102, ...PERSON })]);
};

const pauseAll = ['pause', '--all'];
const refusedPause = (store: EventStore): Promise<void> => refuses(store, pauseAll, /rank/i);

describe('a rank of a split order', () => {
  it('stands while a sub-order brews, and ends with its pull request', async () => {
    const store = split([sub(101)]);
    brewing(store);
    await refusedPause(store);
    merge(store);
    await accepts(store, pauseAll);
  });

  for (const type of ['sub_order.merged', 'sub_order.dropped'] as const) {
    it(`stands while a sub-order is left to start, until it is recorded: ${type}`, async () => {
      const store = split([sub(101), sub(102)]);
      brewing(store);
      merge(store);
      await refusedPause(store);
      byHand(store, type);
      await accepts(store, pauseAll);
    });

    it(`waits for no sub-order already recorded: ${type}`, async () => {
      const store = split([sub(101), sub(102)]);
      brewing(store);
      byHand(store, type);
      await refusedPause(store);
      merge(store);
      await accepts(store, pauseAll);
    });
  }

  it("waits for no person's entry", async () => {
    const store = split([sub(101), sub(102, { touches: ['.claude/rules/cli.md'] })]);
    brewing(store);
    merge(store);
    await accepts(store, pauseAll);
  });

  it('waits for no sub-order of another order', async () => {
    const store = split([sub(101)]);
    append(store, [
      eventBuilders['batch.ordered']({ batchId: 'b3', order: { issue: 200 }, routeBy: at }),
      eventBuilders['order.decomposed']({ batchId: 'b3', subOrders: [sub(201)] }),
    ]);
    brewing(store);
    merge(store);
    await accepts(store, pauseAll);
  });

  it("waits for the sub-order when only the order's first batch was cancelled", async () => {
    const store = storeOf();
    issue(store, { kind: 'cancel', batchId: 'b1', ...PERSON });
    append(store, [
      eventBuilders['batch.ordered']({ batchId: 'b2', order: { issue: 100 }, routeBy: at }),
    ]);
    decisions.ranked(store);
    append(store, [
      eventBuilders['order.decomposed']({ batchId: 'b2', subOrders: [sub(101)] }),
      onTap('b2'),
    ]);
    await refusedPause(store);
  });

  it('waits for no sub-order once the order is cancelled', async () => {
    const store = split([sub(101)]);
    await refusedPause(store);
    append(store, [eventBuilders['batch.cancelled']({ batchId: 'b1', ...PERSON })]);
    await accepts(store, pauseAll);
  });
});

describe('an order that is on tap with no pull request', () => {
  const tapped = (decide: (store: EventStore) => void): EventStore => {
    const store = storeOf();
    decide(store);
    append(store, [onTap()]);
    return store;
  };

  it('has ended for a rank of it', async () => {
    await accepts(tapped(decisions.ranked), pauseAll);
  });

  it('has ended for a retry of a batch a person stopped', async () => {
    await accepts(
      tapped((store) => {
        decisions.stopped(store);
        issue(store, { kind: 'retry', batchId: 'b1', ...PERSON });
        fail(store, 'brew');
      }),
      pauseAll,
    );
  });

  it('gets nothing from a later continue --all, which still refuses pause --all', async () => {
    const reordered = (): EventStore => {
      const store = tapped(() => {});
      decisions.continuedAll(store);
      append(store, [
        eventBuilders['batch.ordered']({ batchId: 'b2', order: { issue: 100 }, routeBy: at }),
      ]);
      return store;
    };
    await accepts(reordered(), ['pause', '100']);
    await refuses(reordered(), pauseAll, /continu/i);
  });
});

describe('what stood on an order that is over, once rack forgot its batches', () => {
  const cancel = (store: EventStore): void =>
    issue(store, { kind: 'cancel', batchId: 'b1', ...PERSON });

  const rank = (store: EventStore, order: { issue: number; repo?: string }): void => {
    append(store, [eventBuilders['order.ranked']({ order, ...PERSON })]);
  };

  for (const [word, decide] of [
    ['a rank', decisions.ranked],
    ['a continue', decisions.continued],
  ] as const) {
    it(`is gone for ${word} of an order a person cancelled`, async () => {
      const store = storeOf();
      decide(store);
      cancel(store);
      store.forget(['b1']);
      await accepts(store, pauseAll);
    });
  }

  for (const [when, forgotten] of [
    ['with its batch still known', []],
    ['once rack forgot its batch', ['b1']],
  ] as const) {
    it(`is not made by a continue that lifts a pause left on it, ${when}`, async () => {
      const store = storeOf();
      decisions.paused(store);
      cancel(store);
      store.forget([...forgotten]);
      issue(store, { kind: 'continue', order: { issue: 100 }, ...PERSON });
      await accepts(store, pauseAll);
    });
  }

  it('is gone for an order of a target repository', async () => {
    const order = { issue: 100, repo: 'acme/api' };
    const store = storeOf(history({ ordered: { order } }));
    rank(store, order);
    cancel(store);
    store.forget(['b1']);
    await accepts(store, pauseAll);
  });

  it('is gone for an order whose last step succeeded and left it on tap', async () => {
    const step = { batchId: 'b1', stepId: 'act', attempt: 1 };
    const store = storeOf([
      eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100 }, routeBy: at }),
      // Its last step opens no pull request, so the batch has none to wait for.
      recipeChosenBy.router({ batchId: 'b1', recipe: 'repitch' }),
      eventBuilders['step.scheduled']({ ...step, deadlineAt: at }),
      eventBuilders['step.started']({ ...step, at }),
    ]);
    decisions.ranked(store);
    const output = { status: 'done', summary: 'Tasted', assumptions: [] };
    issue(store, { kind: 'finish', ...step, ending: { kind: 'succeeded', output } });
    assert.ok(eventsOf(store).some(({ type }) => type === 'batch.on_tap'));
    store.forget(['b1']);
    await accepts(store, pauseAll);
  });

  it('is gone for a split order whose last pull request merged', async () => {
    const store = split([sub(101)]);
    brewing(store);
    const ended = eventBuilders['pull_request.ended']({ batchId: 'b2', pullRequest });
    issue(store, { kind: 'record', event: ended });
    store.forget(['b1', 'b2']);
    await accepts(store, pauseAll);
  });

  for (const [kind, more] of [
    ['merged', { pullRequest: 'https://github.com/acme/api/pull/9' }],
    ['drop', { reason: 'measured again first' }],
  ] as const) {
    it(`is gone for a split order whose last sub-order a person recorded: ${kind}`, async () => {
      const store = split([sub(101), sub(102)]);
      brewing(store);
      merge(store);
      issue(store, { kind, subOrders: [102], ...more, ...PERSON });
      store.forget(['b1', 'b2']);
      await accepts(store, pauseAll);
    });
  }

  it('stays while a sub-order is left to start as a pull request merges: regression test', async () => {
    const store = split([sub(101), sub(102)]);
    brewing(store);
    const ended = eventBuilders['pull_request.ended']({ batchId: 'b2', pullRequest });
    issue(store, { kind: 'record', event: ended });
    await refusedPause(store);
  });

  /** A batch of `order` that waits to be routed: a rank of an order with none holds nothing back. */
  const queued = (store: EventStore, order: { issue: number; repo?: string }): void => {
    append(store, [eventBuilders['batch.ordered']({ batchId: 'b2', order, routeBy: at })]);
  };

  it('stays for a queued order of the same number in another repository: regression test', async () => {
    const store = storeOf();
    const order = { issue: 100, repo: 'acme/api' };
    decisions.ranked(store);
    rank(store, order);
    cancel(store);
    store.forget(['b1']);
    queued(store, order);
    await refusedPause(store);
  });

  it('holds a rank made after the order ended: regression test', async () => {
    const store = storeOf();
    decisions.ranked(store);
    cancel(store);
    store.forget(['b1']);
    decisions.ranked(store);
    queued(store, { issue: 100 });
    await refusedPause(store);
  });
});

describe('a rank of an issue with no batch', () => {
  const ranked = (): EventStore => {
    const store = storeOf();
    append(store, [eventBuilders['order.ranked']({ order: { issue: 555 }, ...PERSON })]);
    return store;
  };

  it('a rank on an issue with no batch does not refuse pause --all', async () => {
    await accepts(ranked(), pauseAll);
  });

  it('leaves a pause of that order refused: regression test', async () => {
    const store = ranked();
    const count = eventsOf(store).length;
    const result = await barkeeper(store, ['pause', '555']);
    assert.notEqual(result.exitCode, 0, result.stdout);
    assert.match(result.stderr, /no batch of/);
    assert.equal(eventsOf(store).length, count);
  });
});

/** An attempt of `brew` in `repo`, by default acme/lib, from `from` to `tip`. */
const inLib = (attempt: number, from: string, tip: string, repo = 'acme/lib'): Event[] => {
  const ref = { batchId: 'b1', stepId: 'brew', attempt };
  const worktree = { repo, path: '/w/lib', branch: 'foedrum/b1', commit: from };
  return [
    eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
    eventBuilders['step.started']({ ...ref, at, worktree }),
    eventBuilders['step.finished']({
      ...ref,
      at,
      outcome: { kind: 'succeeded', output: null },
      tip,
    }),
  ];
};

const skipAtTaste = (store: EventStore): void => {
  fail(store, 'taste');
  issue(store, { kind: 'skip', batchId: 'b1', ...PERSON });
};

describe('the commits a rewind of the Barkeeper is measured against', () => {
  it('are those of the latest decision that refuses going back, not of a later one', async () => {
    const store = storeOf(history({ end: BREW_TIP }));
    skipAtTaste(store);
    ran(store, 'tidy', { kind: 'succeeded', output: null }, { from: BREW_TIP, tip: TIP });
    // A take-over holds the work up to TIP, and its row refuses only the end.
    decisions.takenOver(store);
    fail(store, 'tidy');
    await accepts(store, rewindTo('tidy', BREW_TIP));
  });

  it('are kept for each repository the batch works in', async () => {
    const worked = (): EventStore => {
      const store = storeOf();
      append(store, inLib(2, PLAN_TIP, BREW_TIP));
      skipAtTaste(store);
      fail(store, 'tidy');
      return store;
    };
    const rewind = (api: string, lib: string) => [...rewindTo('tidy', api), `acme/lib=${lib}`];
    await refuses(worked(), rewind(TIP, PLAN_TIP), /skip/i);
    await refuses(worked(), rewind(BREW_TIP, BREW_TIP), /skip/i);
    await accepts(worked(), rewind(TIP, BREW_TIP));
  });

  /** Work in acme/lib, spelt `repo` where it ran, up to BREW_TIP, then a person's skip. */
  const heldInLib = (repo?: string): EventStore => {
    const store = storeOf();
    append(store, inLib(2, PLAN_TIP, BREW_TIP, repo));
    skipAtTaste(store);
    fail(store, 'tidy');
    return store;
  };
  const both = (lib: string, repo = 'acme/lib') => [...rewindTo('tidy'), `${repo}=${lib}`];

  it('are kept for a repository an attempt ran in under a name with capitals', async () => {
    await refuses(heldInLib('Acme/Lib'), both(PLAN_TIP), /skip/i);
  });

  it('are found for a repository typed with capitals', async () => {
    await refuses(heldInLib(), both(PLAN_TIP, 'Acme/Lib'), /skip/i);
  });

  it('take a rewind that names a repository with held work in capitals: regression test', async () => {
    await accepts(heldInLib(), both(BREW_TIP, 'Acme/Lib'));
  });

  it('are those a person rewound to, in a repository typed with capitals', async () => {
    const store = storeOf();
    fail(store, 'brew');
    const shas = { 'Acme/API': BREW_TIP };
    issue(store, { kind: 'rewind', batchId: 'b1', toStepId: 'brew', shas, ...PERSON });
    fail(store, 'tidy');
    await accepts(store, rewindTo('tidy', BREW_TIP));
  });

  it('a rewind of the Barkeeper that leaves out a repository with held work is refused', async () => {
    const store = heldInLib();
    const count = eventsOf(store).length;
    const result = await barkeeper(store, rewindTo('tidy'));
    assert.notEqual(result.exitCode, 0, result.stdout);
    assert.match(result.stderr, /acme\/lib/);
    assert.equal(eventsOf(store).length, count);
  });

  it('take a rewind that leaves out a repository with no held work: regression test', async () => {
    const store = storeOf();
    skipAtTaste(store);
    append(store, inLib(2, PLAN_TIP, BREW_TIP));
    fail(store, 'tidy');
    await accepts(store, rewindTo('tidy'));
  });

  it("leave a person's rewind free to leave out a repository: regression test", async () => {
    const store = heldInLib();
    const result = await runCli(
      rewindTo('tidy'),
      storeCliContext(store, recipes, { resolveRewindCommits }),
    );
    assert.equal(result.exitCode, 0, result.stderr);
  });

  it("leave out the commit a proof's attempt reached", async () => {
    const store = storeOf(history({ end: BREW_TIP }));
    const ref = { batchId: 'b1', stepId: 'prove', attempt: 1 };
    // Built at run time: a full sha written out would look like a key to the commit secret scan.
    const [started, reached] = ['8'.repeat(40), '9'.repeat(40)];
    const [, start, finish] = attemptEvents(
      'prove',
      1,
      { kind: 'succeeded', output: null },
      { from: started, tip: reached },
    ) as [Event, Event, Event];
    append(store, [
      eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
      proofChosenEvent({
        ...ref,
        proposal: 'rule-a',
        source: { batch: '908-1', step: 'taste', attempt: 1 },
      }),
      start,
      finish,
    ]);
    skipAtTaste(store);
    fail(store, 'tidy');
    await accepts(store, rewindTo('tidy', BREW_TIP));
  });
});
