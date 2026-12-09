import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectKey } from '../../src/engine/effect-key.ts';
import { emptyState, fold, type State } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';

// How many events each copy test folds: a copy per event makes n²/2 entry copies of the growing
// map (500,000 here), a copy per `fold()` call at most n.
const n = 1000;

/**
 * How many entries `run` copies out of another collection, as `new Map(entries)` does. The maps
 * `run` builds are of a counting subclass, so a test never compares them with plain maps.
 */
const copiedEntries = (run: () => unknown): number => {
  const Native = globalThis.Map;
  let copied = 0;
  class CountingMap<K, V> extends Native<K, V> {
    constructor(entries?: Iterable<readonly [K, V]> | null) {
      super(entries);
      if (entries !== undefined && entries !== null) copied += this.size;
    }
  }
  globalThis.Map = CountingMap as unknown as MapConstructor;
  try {
    run();
  } finally {
    globalThis.Map = Native;
  }
  return copied;
};

const upTo = (count: number): number[] => Array.from({ length: count }, (_, i) => i + 1);

const ordered = (i: number): Event =>
  eventBuilders['batch.ordered']({ batchId: `b${i}`, order: { issue: i } });

describe('fold: no whole-map copy per event', () => {
  // Each case folds `n` events that grow one map of the state, onto a state that `before` made.
  const cases: [string, Event[], Event[]][] = [
    [
      'effects',
      [ordered(1), eventBuilders['step.scheduled']({ batchId: 'b1', stepId: 'plan', attempt: 1 })],
      upTo(n).map((i) =>
        eventBuilders['effect.applied']({
          key: effectKey.encode({ batchId: 'b1', effect: `effect-${i}` }),
          result: i,
        }),
      ),
    ],
    ['batches and orders', [], upTo(n).map(ordered)],
    [
      'batches an event updates',
      upTo(n).map(ordered),
      upTo(n).map((i) => eventBuilders['order.approved']({ batchId: `b${i}` })),
    ],
    [
      'sub-orders and orders of a breakdown',
      upTo(n).map(ordered),
      upTo(n).map((i) =>
        eventBuilders['order.decomposed']({
          batchId: `b${i}`,
          subOrders: [{ issue: n + i, repo: 'acme/web' }],
        }),
      ),
    ],
    ['ranks', [], upTo(n).map((i) => eventBuilders['order.ranked']({ order: { issue: i } }))],
    [
      'bottles',
      [],
      upTo(n).map((i) => eventBuilders['bottle.opened']({ bottleId: `k${i}`, subOrders: [i] })),
    ],
    [
      'the system map',
      [],
      upTo(n).map((i) => eventBuilders['system.mapped']({ repo: `acme/repo-${i}` })),
    ],
  ];

  for (const [name, before, events] of cases) {
    it(`copies no map that grows with the store for ${name}`, () => {
      const state = fold(before);
      const copied = copiedEntries(() => fold(events, state));
      assert.ok(
        copied <= 2 * n,
        `${events.length} events copied ${copied} map entries, about one per event for every earlier one`,
      );
    });
  }
});

describe('fold: the state it was given and the states it returned stay as they were', () => {
  const mixed: Event[] = [
    ordered(100),
    eventBuilders['step.scheduled']({ batchId: 'b100', stepId: 'plan', attempt: 1 }),
    eventBuilders['effect.applied']({
      key: effectKey.encode({ batchId: 'b100', stepId: 'plan', attempt: 1, effect: 'pr' }),
      result: { number: 7 },
    }),
    eventBuilders['bottle.opened']({ bottleId: 'k1', subOrders: [101] }),
    eventBuilders['system.mapped']({ repo: 'acme/web' }),
    eventBuilders['order.ranked']({ order: { issue: 100 } }),
    eventBuilders['order.approved']({ batchId: 'b100' }),
    eventBuilders['order.decomposed']({
      batchId: 'b100',
      subOrders: [{ issue: 101, repo: 'acme/web' }],
    }),
    ordered(101),
    eventBuilders['order.ranked']({ order: { issue: 101 } }),
    eventBuilders['effect.applied']({
      key: effectKey.encode({ batchId: 'b101', effect: 'claim.label' }),
      result: null,
    }),
  ];
  const prefix = mixed.slice(0, 5);
  const rest = mixed.slice(5);

  it('leaves the state it was given as it was', () => {
    const given = fold(prefix);
    const before = structuredClone(given);
    fold(rest, given);
    assert.deepStrictEqual(given, before);
  });

  it('leaves a state it returned as it was when a later fold continues from it', () => {
    const first = fold(prefix);
    const second = fold(rest.slice(0, 3), first);
    const before = structuredClone(second);
    fold(rest.slice(3), second);
    assert.deepStrictEqual(second, before);
  });

  it('gives two folds from one state results that do not share what they recorded', () => {
    const given = fold(prefix);
    const left: State = fold(rest, given);
    const right: State = fold([eventBuilders['system.mapped']({ repo: 'acme/api' })], given);
    assert.deepStrictEqual(left, fold(mixed));
    assert.deepStrictEqual([...right.systemMap.keys()].sort(), ['acme/api', 'acme/web']);
    assert.deepStrictEqual([...left.systemMap.keys()], ['acme/web']);
    assert.equal(left.effects.size, 2);
    assert.equal(right.effects.size, 1);
  });

  it('never writes into the empty state it starts from', () => {
    fold(mixed);
    fold(mixed.slice(0, 3));
    const maps = [
      emptyState.orders,
      emptyState.subOrders,
      emptyState.batches,
      emptyState.bottles,
      emptyState.merges,
      emptyState.effects,
      emptyState.pauses.orders,
      emptyState.ranks,
      emptyState.systemMap,
    ];
    assert.deepStrictEqual(
      maps.map((map) => map.size),
      maps.map(() => 0),
    );
    assert.deepStrictEqual(emptyState.releases, []);
  });

  it('folds the events in two parts to what it folds in one', () => {
    assert.deepStrictEqual(fold(rest, fold(prefix)), fold(mixed));
  });
});
