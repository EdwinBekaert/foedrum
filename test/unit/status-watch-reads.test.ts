// What the watch board keeps from one board to the next (ADR 1523): the state it folded, read in
// the events after the last, and the Brewery's files, read once. A store that counts what it is
// asked, over the real store; real files for the loaders, which a unit test may hold.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { boardSlots, boardState } from '../../src/cli/status-watch-reads.ts';
import { loadBrewery } from '../../src/engine/brewery-files.ts';
import { runningChecks } from '../../src/engine/check-slots.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold } from '../../src/engine/fold.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { removeTree } from '../../src/platform/remove.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import type { Event } from '../../src/schemas/events.ts';
import { breweryConfig } from '../helpers/brewery-config.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

/** The fields of the order of `issue`'s first batch (ADR 1249m). */
const orderOf = (issue: number) => ({
  batchId: `${issue}-1`,
  order: { issue },
  routeBy: '2026-12-31T00:00:00.000Z',
});

const append = (store: EventStore, ...events: Event[]): void => {
  store.withTransaction((tx) => {
    for (const event of events) tx.append(event);
  });
};

/** `store` as it is, that records the id each read of its events starts after, and fails a read it is told to. */
const counting = (store: EventStore, failing: ReadonlySet<number> = new Set()) => {
  const after: number[] = [];
  const counted: EventStore = {
    ...store,
    eventsAfter: (afterId, limit) => {
      after.push(afterId);
      if (failing.has(after.length)) throw new Error('database is locked');
      return store.eventsAfter(afterId, limit);
    },
  };
  return { store: counted, after };
};

describe('the state the watch board keeps (ADR 1523)', () => {
  let store: EventStore;
  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
  });
  afterEach(() => store.close());

  it('reads the events after the last one it folded, once at each of ten boards, and never from the first after the first board', () => {
    const watched = counting(store);
    const state = boardState(watched.store);
    append(
      store,
      eventBuilders['batch.ordered'](orderOf(11)),
      eventBuilders['batch.ordered'](orderOf(12)),
    );
    for (let board = 1; board <= 10; board++) {
      // One more event arrives before the third board; the others see none.
      if (board === 3) append(store, eventBuilders['batch.ordered'](orderOf(13)));
      state();
    }
    assert.deepEqual(watched.after, [0, 2, 2, 3, 3, 3, 3, 3, 3, 3]);
  });

  it('holds the state of every event stored, folded from the first', () => {
    const watched = counting(store);
    const state = boardState(watched.store);
    append(store, eventBuilders['batch.ordered'](orderOf(11)));
    state();
    append(
      store,
      eventBuilders['batch.ordered'](orderOf(12)),
      eventBuilders['batch.ordered'](orderOf(13)),
    );
    state();
    append(store, eventBuilders['batch.ordered'](orderOf(14)));
    assert.deepEqual(
      state(),
      fold([
        eventBuilders['batch.ordered'](orderOf(11)),
        eventBuilders['batch.ordered'](orderOf(12)),
        eventBuilders['batch.ordered'](orderOf(13)),
        eventBuilders['batch.ordered'](orderOf(14)),
      ]),
    );
  });

  it('folds again from the first after a forget of this connection, then reads after the last again', () => {
    const watched = counting(store);
    const state = boardState(watched.store);
    append(
      store,
      eventBuilders['batch.ordered'](orderOf(11)),
      eventBuilders['batch.ordered'](orderOf(12)),
    );
    state();
    store.forget(['11-1']);
    const after = state();
    assert.deepEqual([...after.batches.keys()], ['12-1']);
    assert.ok(watched.after.slice(1).includes(0), 'the board after the forget read from the first');
    const reads = watched.after.length;
    append(store, eventBuilders['batch.ordered'](orderOf(13)));
    assert.deepEqual([...state().batches.keys()], ['12-1', '13-1']);
    assert.deepEqual(watched.after.slice(reads), [2]);
  });

  it('keeps its state when a read fails, and folds each event once when it reads again', () => {
    const watched = counting(store, new Set([2]));
    const state = boardState(watched.store);
    append(store, eventBuilders['batch.ordered'](orderOf(11)));
    state();
    append(store, eventBuilders['batch.ordered'](orderOf(12)));
    assert.throws(() => state(), /database is locked/);
    assert.deepEqual(
      state(),
      fold([
        eventBuilders['batch.ordered'](orderOf(11)),
        eventBuilders['batch.ordered'](orderOf(12)),
      ]),
    );
    assert.deepEqual(watched.after, [0, 1, 1]);
  });
});

describe('the state the watch board keeps of a store another process forgets in (ADR 1523, ADR 0383)', () => {
  let dir: TempDir;
  beforeEach(() => {
    dir = makeTempDir('status-watch-reads');
  });
  afterEach(() => removeTree(dir.path));

  it("folds again from the first when rack's connection forgot a batch the board holds", () => {
    const path = join(dir.path, 'index.db');
    const rack = openSqliteEventStore(path);
    // The batch rack forgets has events before and after those of the one that stays.
    append(
      rack,
      eventBuilders['batch.ordered'](orderOf(11)),
      eventBuilders['batch.ordered'](orderOf(12)),
    );
    append(
      rack,
      eventBuilders['step.scheduled']({
        batchId: '11-1',
        stepId: 'plan',
        attempt: 1,
        deadlineAt: '2026-12-31T00:00:00.000Z',
      }),
    );
    const board = openSqliteEventStore(path, { readOnly: true });
    try {
      const state = boardState(board);
      assert.deepEqual([...state().batches.keys()], ['11-1', '12-1']);
      rack.forget(['11-1']);
      assert.equal(board.forgotten(), 0, 'the board made no forget itself');
      assert.deepEqual([...state().batches.keys()], ['12-1']);
      append(rack, eventBuilders['batch.ordered'](orderOf(14)));
      assert.deepEqual([...state().batches.keys()], ['12-1', '14-1']);
    } finally {
      board.close();
      rack.close();
    }
  });
});

describe('the check slots of the watch board (ADR 1523, ADR 1399)', () => {
  let brewery: TempDir;
  beforeEach(() => {
    brewery = makeTempDir('status-watch-slots');
  });
  afterEach(() => removeTree(brewery.path));

  const startedAt = '2026-10-15T12:00:00.000Z';
  const deadlineAt = '2026-12-31T00:00:00.000Z';
  /** A batch of the default `deep-brew` recipe whose `mutants` step, a Brett step, has started. */
  const mutating = (issue: number): Event[] => {
    const batchId = `${issue}-1`;
    return [
      eventBuilders['batch.ordered']({ batchId, order: { issue }, routeBy: deadlineAt }),
      recipeChosenBy.label({ batchId, recipe: 'deep-brew', reason: 'label' }),
      eventBuilders['step.scheduled']({ batchId, stepId: 'mutants', attempt: 1, deadlineAt }),
      eventBuilders['step.started']({ at: startedAt, batchId, stepId: 'mutants', attempt: 1 }),
    ];
  };

  /** The loaders over the Brewery's files, each counting its calls. */
  const loaders = (fields: object = { checkConcurrency: 2 }) => {
    const loaded = loadBrewery(brewery.path);
    const calls = { config: 0, recipes: 0, brewers: 0, workRoot: 0, served: 0 };
    const served: { cap: number | undefined; read: (string | undefined)[] } = {
      cap: undefined,
      read: [],
    };
    const reads = {
      config: () => {
        calls.config++;
        return BreweryConfig.parse(
          breweryConfig({ brewery: 'acme/brewery', users: ['ada'], repositories: {}, ...fields }),
        );
      },
      recipes: () => {
        calls.recipes++;
        return loaded.recipes;
      },
      brewers: () => {
        calls.brewers++;
        return loaded.brewers;
      },
      workRoot: () => {
        calls.workRoot++;
        return '/work';
      },
      servedCheckConcurrency: (workRoot?: string) => {
        calls.served++;
        served.read.push(workRoot);
        return served.cap;
      },
      now: () => new Date('2026-12-05T10:00:00.000Z'),
    };
    return { reads, calls, served };
  };

  it('reads foedrum.jsonc, the recipes and the brewers once across ten boards', () => {
    const { reads, calls } = loaders();
    const slots = boardSlots(reads);
    const state = fold(mutating(91));
    for (let board = 0; board < 10; board++) slots({ state, leased: new Set() });
    assert.deepEqual([calls.config, calls.recipes, calls.brewers], [1, 1, 1]);
  });

  it("finds the work root once across ten boards and reads the running serve's holder file at each (ADR 1523, #1753)", () => {
    const { reads, calls, served } = loaders();
    const slots = boardSlots(reads);
    const state = fold(mutating(91));
    for (let board = 0; board < 10; board++) slots({ state, leased: new Set() });
    assert.deepEqual([calls.workRoot, calls.served], [1, 10]);
    assert.deepEqual(
      served.read,
      Array.from({ length: 10 }, () => '/work'),
    );
  });

  it("counts each board's own state against the brewers it read, a Brett step among the checks", () => {
    const { reads } = loaders();
    const slots = boardSlots(reads);
    const first = slots({ state: fold(mutating(91)), leased: new Set() });
    const second = slots({ state: fold([...mutating(91), ...mutating(92)]), leased: new Set() });
    assert.equal(first?.cap, 2);
    assert.equal(runningChecks(fold(mutating(91)), first ?? assert.fail('no slots')), 1);
    assert.equal(
      runningChecks(fold([...mutating(91), ...mutating(92)]), second ?? assert.fail('no slots')),
      2,
    );
  });

  it('gives each board the batches a driver holds a lease of, as that board read them', () => {
    const { reads } = loaders();
    const slots = boardSlots(reads);
    const state = fold(mutating(91));
    const first = slots({ state, leased: new Set(['91-1']) });
    const second = slots({ state, leased: new Set() });
    const ref = { batchId: '91-1', stepId: 'mutants', attempt: 1 };
    assert.equal(first?.starts?.(ref), true);
    assert.equal(second?.starts?.(ref), false);
  });

  it('reads the cap the running serve recorded at each board, so a serve started during the watch counts', () => {
    const { reads, calls, served } = loaders({ checkConcurrency: 4 });
    const slots = boardSlots(reads);
    const state = fold(mutating(91));
    const before = slots({ state, leased: new Set() });
    served.cap = 3;
    const after = slots({ state, leased: new Set() });
    assert.equal(before?.cap, 4);
    assert.equal(after?.cap, 3);
    assert.equal(after?.nextCap, 4);
    assert.equal(calls.served, 2);
  });

  it('gives no slots while neither foedrum.jsonc nor the running serve names a cap', () => {
    const { reads } = loaders({});
    const slots = boardSlots(reads);
    assert.equal(slots({ state: fold(mutating(91)), leased: new Set() }), undefined);
  });
});
