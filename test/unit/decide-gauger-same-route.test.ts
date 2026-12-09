// A Taster whose findings route already goes to the Gauger keeps to it when its end names findings
// of the Gauger: the batch goes back along its own route, not along a second one.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import {
  roundRef,
  scheduledAttempt,
  startedAttempt,
  succeededAttempt,
} from '../helpers/commit-round-events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
const context: Context = {
  now: new Date('2026-10-15T12:00:00.000Z'),
  reminderMs: 48 * 3_600_000,
  routingMs: 3_600_000,
  recipes: loaded.recipes,
};
const TIP = 'c'.repeat(40);

const events: Event[] = [
  eventBuilders['batch.ordered']({
    batchId: 'b1',
    order: { issue: 100 },
    routeBy: '2026-12-31T00:00:00.000Z',
  }),
  recipeChosenBy.label({ batchId: 'b1', recipe: 'deep-brew', reason: 'x' }),
  scheduledAttempt('gauge', 1),
  startedAttempt('gauge', 1, TIP),
  succeededAttempt('gauge', 1, TIP),
  scheduledAttempt('red', 1),
  startedAttempt('red', 1, TIP),
  succeededAttempt('red', 1, TIP),
  scheduledAttempt('taste-tests', 1),
  startedAttempt('taste-tests', 1, TIP),
];

describe('a Taster whose route goes to the Gauger (ADR 0528)', () => {
  it('goes back to the Gauger along its own route, though its end names findings of the Gauger', () => {
    const decision = decide(
      fold(events),
      {
        kind: 'finish',
        ...roundRef('taste-tests', 1),
        ending: {
          kind: 'blocked',
          blockerKind: 'findings',
          summary: 'The tests cannot fail',
          findings: [
            {
              file: 'test/add.test.mjs',
              line: 2,
              severity: 'major',
              why: 'the assertion cannot fail',
              introduced: true,
              confidence: 0.9,
            },
          ],
          ofGauger: [0],
        },
      },
      context,
    );
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    const scheduled = decision.kind === 'accepted' ? decision.events : [];
    assert.deepEqual(
      scheduled.flatMap((event) =>
        event.type === 'step.scheduled'
          ? [{ step: `${event.stepId}#${event.attempt}`, route: event.route }]
          : [],
      ),
      [{ step: 'gauge#2', route: { from: 'taste-tests', why: 'findings' } }],
    );
  });
});
