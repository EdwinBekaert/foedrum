// What the known-kind rule counts and names (ADR 1308c): only the resolutions of batches that brewed
// the recipe of this one when the stop was resolved, since a rewind goes back to a step its recipe
// has, and only a command the batch's stop offers.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Batch, fold } from '../../src/engine/fold.ts';
import { remediesFor } from '../../src/engine/stop-history.ts';
import { cannotTellText } from '../../src/engine/stuck-text.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { blocked, ordered, ran, rewoundTo, stuck } from '../helpers/stop-events.ts';
import { stuckBatch } from '../helpers/stuck-reasons.ts';

const choose = (batchId: string, recipe: string): Event =>
  eventBuilders['batch.recipe_chosen']({ batchId, recipe });

/** The batch `batchId`, which brews `recipe`, stopped at implement. */
const stopped = (batchId: string, recipe: string): Event[] => [
  ordered(batchId),
  choose(batchId, recipe),
  ...ran('implement', 1, { worked: false, batchId }),
  stuck(blocked(`the stop of ${batchId}`), batchId),
];

/** That batch, rewound to implement, and implement then succeeded: the rewind worked. */
const rewoundAndWorked = (batchId: string, recipe: string): Event[] => [
  ...stopped(batchId, recipe),
  rewoundTo('implement', batchId),
  ...ran('implement', 2, { batchId }),
];

const batchOf = (events: readonly Event[], batchId: string): Batch =>
  fold([...events]).batches.get(batchId) ?? assert.fail(`no batch ${batchId}`);

const worked = { command: 'rewind', toStepId: 'implement', worked: 1, tried: 1 };

describe('what resolved the stops of the same fingerprint, of batches that brew the same recipe (ADR 1308c)', () => {
  it('counts the rewind of a batch that brews the same recipe', () => {
    const events = [...rewoundAndWorked('b3', 'brew'), ...stopped('b9', 'brew')];
    assert.deepEqual(remediesFor(fold(events), batchOf(events, 'b9')), [worked]);
  });

  it('leaves out the rewind of a batch that brews another recipe, which may have no such step', () => {
    const events = [...rewoundAndWorked('b3', 'other'), ...stopped('b9', 'brew')];
    assert.deepEqual(remediesFor(fold(events), batchOf(events, 'b9')), []);
  });

  it('counts the rewind by the recipe its batch brewed then, not the one it brews now', () => {
    const events = [
      ...rewoundAndWorked('b3', 'deep-brew'),
      choose('b3', 'brew'),
      ...stopped('b8', 'deep-brew'),
      ...stopped('b9', 'brew'),
    ];
    const state = fold(events);
    assert.deepEqual(remediesFor(state, batchOf(events, 'b8')), [worked]);
    assert.deepEqual(remediesFor(state, batchOf(events, 'b9')), []);
  });
});

describe('the known-kind rule for a batch that is not Stuck', () => {
  it('keeps the line that says Foedrum cannot tell, though a retry worked before', () => {
    const reason = { kind: 'stopped', stepId: 'implement', by: 'ann', via: 'terminal' } as const;
    const batch = { ...stuckBatch(reason, ['retry']), lane: { kind: 'brewing' } } as const;
    const text = cannotTellText(batch, reason, '41', (command) => command, undefined, [
      { command: 'retry', worked: 1, tried: 1 },
    ]);
    assert.match(text, /^Foedrum cannot tell which option is right: read /);
  });
});
