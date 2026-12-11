// A prove attempt a pause stopped runs again with the proof it had (ADR 1192e), though a later prove
// attempt runs beside it. Folded events and decide; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, proofChosenEvent, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';

const now = new Date('2026-10-15T12:00:00.000Z');
const atNow = now.toISOString();
const ahead = '2026-10-15T13:00:00.000Z';

const context: Context = {
  now,
  reminderMs: 48 * hour,
  routingMs: hour,
  recipes: fakeRecipes({
    learn: fakeRecipe({
      steps: ['crop', 'prove', 'act'],
      proposes: ['crop'],
      proves: { prove: 'crop' },
      pullRequests: [],
    }),
  }),
};

const ref = (attempt: number) => ({ batchId: 'b1', stepId: 'prove', attempt });
const proofA = { proposal: 'rule-a', source: { batch: '1-1', step: 'taste', attempt: 1 } };
const proofB = { proposal: 'rule-b', source: { batch: '2-1', step: 'taste', attempt: 2 } };

// Prove attempt 1 proves rule A and attempt 2 rule B, both started, after a finished crop.
const proving: Event[] = [
  eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100 } }),
  recipeChosenBy.label({ batchId: 'b1', recipe: 'learn', reason: 'label' }),
  eventBuilders['step.scheduled']({ batchId: 'b1', stepId: 'crop', attempt: 1 }),
  eventBuilders['step.started']({ batchId: 'b1', stepId: 'crop', attempt: 1, at: atNow }),
  eventBuilders['step.finished']({ batchId: 'b1', stepId: 'crop', attempt: 1, at: atNow }),
  eventBuilders['step.scheduled']({ ...ref(1), deadlineAt: ahead }),
  proofChosenEvent({ ...ref(1), ...proofA }),
  eventBuilders['step.scheduled']({ ...ref(2), deadlineAt: ahead }),
  proofChosenEvent({ ...ref(2), ...proofB }),
  eventBuilders['step.started']({ ...ref(1), at: atNow }),
  eventBuilders['step.started']({ ...ref(2), at: atNow }),
];

describe('decide: the end of a prove attempt a pause stopped (ADR 1192e)', () => {
  it("schedules its retry with that attempt's proof, not the latest attempt's", () => {
    const decision = decide(
      fold(proving),
      { kind: 'finish', ...ref(1), ending: { kind: 'cancelled' }, paused: true },
      context,
    );
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    const events = decision.kind === 'accepted' ? decision.events : [];
    const retry = events.find((event) => event.type === 'step.scheduled');
    assert.ok(retry?.type === 'step.scheduled' && retry.retry === true, JSON.stringify(events));
    assert.equal(retry.attempt, 3);
    const chosen = events.find((event) => event.type === 'proof.chosen');
    assert.ok(chosen?.type === 'proof.chosen', JSON.stringify(events));
    assert.deepStrictEqual(
      { proposal: chosen.proposal, source: chosen.source, attempt: chosen.attempt },
      { ...proofA, attempt: 3 },
    );
  });
});
