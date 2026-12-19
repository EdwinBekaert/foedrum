// The command lines of an answer that resumes a batch: which of the events a command writes
// speaks, and what an answer says when no other event of its command came first (#1680).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { commandLines } from '../../src/cli/serve-lines.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

const at = '2026-10-17T12:00:00.000Z';

const state = fold([
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: at }),
]);

const said = (typed: Event[]): string[] => commandLines(state, typed);
const answered = eventBuilders['batch.resumed']({ batchId: '12-1', action: 'answer' });

describe('commandLines of an answer', () => {
  it('says an answer with no event before it in its command, with no count', () => {
    assert.deepStrictEqual(said([answered]), ['#12  -  answered']);
  });

  it('says who typed an answer with no event before it in its command (#2005)', () => {
    const named = eventBuilders['batch.resumed']({
      batchId: '12-1',
      action: 'answer',
      by: 'bo as ada',
    });
    assert.deepStrictEqual(said([named]), ['#12  -  answered by ada']);
  });

  it('says an answer after an event that is not its own command, as an answer of its own', () => {
    assert.deepStrictEqual(said([eventBuilders['batch.on_tap']({ batchId: '12-1' }), answered]), [
      '#12  -  answered',
    ]);
  });

  it('leaves the resume of a continue to the line of the approval it follows', () => {
    const lines = said([eventBuilders['order.approved']({ batchId: '12-1' }), answered]);
    assert.equal(lines.length, 1, lines.join('\n'));
    assert.match(lines[0] ?? '', /^#12 {2}- {2}changes to its issue approved$/);
  });

  it('leaves the resume of an allow to the line of the push it lets go', () => {
    const lines = said([
      eventBuilders['push.allowed']({ batchId: '12-1', why: 'a fixture' }),
      answered,
    ]);
    assert.deepStrictEqual(lines, ['#12  -  refused push allowed: a fixture']);
  });

  it('leaves the resume of a recipe the answer chose to the line of the recipe', () => {
    const chosen = recipeChosenBy.human({ batchId: '12-1', recipe: 'porter' });
    const lines = commandLines(fold([chosen], state), [chosen, answered]);
    assert.deepStrictEqual(lines, ['#12  porter  recipe set to porter']);
  });

  it('says no line for a recipe a label or the router chose', () => {
    assert.deepStrictEqual(
      said([
        recipeChosenBy.label({ batchId: '12-1', recipe: 'stout', reason: 'label' }),
        recipeChosenBy.router({ batchId: '12-1', recipe: 'stout', reason: 'the router chose it' }),
      ]),
      [],
    );
  });

  it('says a list of proposals that accepts none with no numbers after the count', () => {
    const lines = said([
      eventBuilders['input.received']({ batchId: '12-1' }),
      eventBuilders['batch.resumed']({ batchId: '12-1', action: 'answer', accepted: [] }),
    ]);
    assert.deepStrictEqual(lines, ['#12  -  answered (1 answer)']);
  });

  it('says an order given by hand with who and from where only when both are there', () => {
    const ordered = eventBuilders['batch.ordered']({
      batchId: '12-1',
      order: { issue: 12 },
      routeBy: at,
    });
    assert.deepStrictEqual(said([{ ...ordered, by: 'ada' }]), []);
    assert.deepStrictEqual(said([{ ...ordered, via: 'terminal' }]), []);
  });
});
