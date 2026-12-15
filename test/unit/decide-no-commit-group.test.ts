// The step after a Cellarman round that committed nothing when the findings it answered came from a
// child of a parallel group, played through `decide` on the default
// nip recipe: the batch goes back into the group, which runs again the children that found
// something and the one that reads the change every round.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import {
  foundFindingsAttempt,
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
const FIRST = 'c'.repeat(40);

const head: Event[] = [
  eventBuilders['batch.ordered']({
    batchId: 'b1',
    order: { issue: 100 },
    routeBy: '2026-12-31T00:00:00.000Z',
  }),
  recipeChosenBy.label({ batchId: 'b1', recipe: 'pint', reason: 'a small change' }),
];

/** The Cellarman, the Finer and green, then the four Tasters of which only acceptance found something. */
const tasted: Event[] = [
  scheduledAttempt('implement', 1),
  startedAttempt('implement', 1, BASE),
  succeededAttempt('implement', 1, FIRST),
  scheduledAttempt('fine', 1),
  startedAttempt('fine', 1, FIRST),
  succeededAttempt('fine', 1, FIRST),
  scheduledAttempt('green', 1),
  startedAttempt('green', 1, FIRST),
  succeededAttempt('green', 1, undefined, true),
  ...['correctness', 'acceptance', 'security', 'design-conformance'].flatMap((id) => [
    scheduledAttempt(id, 1),
    startedAttempt(id, 1, FIRST),
    id === 'acceptance' ? foundFindingsAttempt(id, 1) : succeededAttempt(id, 1),
  ]),
  scheduledAttempt('implement', 2, { from: 'acceptance', why: 'findings' }),
  startedAttempt('implement', 2, FIRST),
];

describe('the pint recipe says whether a step is a check (ADR 0514)', () => {
  const pint = loaded.recipes.find('pint');

  it('says a check step is one, and a brewer step or a parallel group is not', () => {
    assert.equal(pint?.check('green'), true);
    assert.equal(pint?.check('fine'), false);
    assert.equal(pint?.check('taste'), false);
  });
});

describe('the step after a Cellarman round that committed nothing, from a parallel group (ADR 0514)', () => {
  it('goes back into the group, running the Tasters that found something and the one that runs every round', () => {
    const command: Command = {
      kind: 'finish',
      ...roundRef('implement', 2),
      ending: { kind: 'succeeded', output: null },
      tip: FIRST,
    };
    const decision = decide(fold([...head, ...tasted]), command, context);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    const events = decision.kind === 'accepted' ? decision.events : [];
    assert.deepStrictEqual(
      events.flatMap((event) =>
        event.type === 'step.scheduled' ? [`${event.stepId}#${event.attempt}`] : [],
      ),
      ['correctness#2', 'acceptance#2'],
    );
  });
});
