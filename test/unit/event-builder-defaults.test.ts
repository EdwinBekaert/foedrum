import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

// The latest of the shared test clocks (`t0` of test/helpers/brew-fixture.ts).
const latestClock = '2026-10-22T12:00:00.000Z';

const dueFields = ['routeBy', 'deadlineAt', 'remindAt', 'until', 'reopensAt'];

/** The values of the fields that name a moment something falls due, wherever they sit in `value`. */
const dueMoments = (value: unknown): string[] => {
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, field]) =>
    dueFields.includes(key) && typeof field === 'string' ? [field] : dueMoments(field),
  );
};

describe('event builders: defaults', () => {
  it('leaves every deadline, reminder and reopening of a default event after the test clocks', () => {
    const withMoments: string[] = [];
    for (const [type, builder] of Object.entries(eventBuilders)) {
      const moments = dueMoments(builder());
      if (moments.length > 0) withMoments.push(type);
      for (const moment of moments) assert.ok(moment > latestClock, `${type}: ${moment}`);
    }
    assert.deepEqual(withMoments.sort(), [
      'batch.ordered',
      'batch.stuck',
      'batch.taken_over',
      'batch.waiting',
      'pull_request.base_check_slot',
      'step.rescheduled',
      'step.scheduled',
      'usage.window_closed',
    ]);
  });
});

// Each row sets a field to a value other than the builder's own, so a builder that ignores the
// override fails.
describe('event builders: overrides that differ from the default', () => {
  const cases = [
    ['step.skipped', { when: 'recipe.slow' }],
    [
      'order.ranked',
      { place: { kind: 'position', position: 2, arrival: '2031-01-02T03:04:05.000Z', tie: 1 } },
    ],
    ['batch.rewound', { toStepId: 'taste' }],
    ['push.allowed', { stepId: 'taste', why: 'a fixture the scan flagged' }],
    ['release.observed', { repo: 'acme/api', package: 'api' }],
    ['bottle.opened', { repo: 'acme/api' }],
    ['batch.ordered', { by: 'grace', via: 'dashboard' }],
  ] as const;

  for (const [type, given] of cases) {
    it(`carries the fields of a ${type} that equal no default`, () => {
      const built: object = eventBuilders[type](given as never);
      const parsed = Event.safeParse(built);
      assert.ok(parsed.success, `rejected: ${String(parsed.error)}`);
      for (const [key, value] of Object.entries(given)) {
        assert.deepEqual(new Map(Object.entries(built)).get(key), value, key);
        assert.notDeepEqual(new Map(Object.entries(eventBuilders[type]())).get(key), value, key);
      }
    });
  }

  it('carries the recipe type of a recipe choice, for each source', () => {
    for (const choose of [recipeChosenBy.label, recipeChosenBy.router, recipeChosenBy.human]) {
      const built = choose({ recipeType: 'mash' });
      assert.equal(built.recipeType, 'mash');
      assert.equal(Event.safeParse(built).success, true);
    }
  });
});
