// Only the Gauger's own round is passed over: another step its check sent back with nothing to
// change still stops, though the Cellarman's step has succeeded. Played through `decide` on the
// default deep-brew recipe.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import {
  failedCheckAttempt,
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

const BASE = 'a'.repeat(40);
const CODE = 'd'.repeat(40);

describe('a survey round its check sent back, with nothing to change', () => {
  it('stops for a person, though the Cellarman’s step has succeeded', () => {
    const history: Event[] = [
      eventBuilders['batch.ordered']({
        batchId: 'b1',
        order: { issue: 100 },
        routeBy: '2026-12-31T00:00:00.000Z',
      }),
      recipeChosenBy.label({ batchId: 'b1', recipe: 'deep-brew', reason: 'a shared path' }),
      scheduledAttempt('implement', 1),
      startedAttempt('implement', 1, BASE),
      succeededAttempt('implement', 1, CODE),
      scheduledAttempt('survey', 1),
      startedAttempt('survey', 1, CODE),
      succeededAttempt('survey', 1, CODE),
      scheduledAttempt('survey-check', 1),
      startedAttempt('survey-check', 1, CODE),
      failedCheckAttempt('survey-check', 1),
      scheduledAttempt('survey', 2, { from: 'survey-check', why: 'failed' }),
      startedAttempt('survey', 2, CODE),
    ];
    const command: Command = {
      kind: 'finish',
      ...roundRef('survey', 2),
      ending: { kind: 'blocked', blockerKind: 'unchanged', summary: 'Nothing to change' },
    };
    const decision = decide(fold(history), command, context);
    assert.ok(decision.kind === 'accepted', JSON.stringify(decision));
    const batch = fold([...history, ...(decision.events as Event[])]).batches.get('b1');
    assert.equal(batch?.lane.kind, 'stuck', JSON.stringify(batch?.lane));
  });
});
