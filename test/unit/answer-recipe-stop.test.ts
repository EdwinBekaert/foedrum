// The stop of a recipe choice takes no note, so its lines show none and a refused note
// names the line to type; and a note nobody took reaches no later attempt. Through decide, the
// stop's text and the fold; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { ORDER_CHANGED_QUESTION } from '../../src/engine/order-changes.ts';
import { PUSH_REFUSED_QUESTION } from '../../src/engine/push-refused.ts';
import { answerFormsOf, stuckLines } from '../../src/engine/stuck-text.ts';
import type { Event, StuckReason } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import { WHY } from '../helpers/rule-why.ts';
import { stuckAtEvents } from '../helpers/stuck-events.ts';

const at = '2026-10-15T12:00:00.000Z';
const note = 'Say so in the help, and keep the flag off by default';
const tip = 'c'.repeat(40);
const recipes = fakeRecipes({
  pint: fakeRecipe({ steps: ['plan', 'implement'] }),
  choose: fakeRecipe({ steps: ['pick', 'act'], chooses: ['pick'] }),
});
const context: Context = { now: new Date(at), reminderMs: 48 * hour, routingMs: hour, recipes };
const asked = {
  q: 'Which recipe brews this?',
  options: ['pint', 'stout'],
  recommended: 'pint',
  whyBlocking: 'the order names none',
};
const choosing: StuckReason = {
  kind: 'needs_input',
  stepId: 'pick',
  questions: [asked],
  choosesRecipe: true,
};
const batchId = '100-1';

describe('the Stuck reason of a step that chooses the recipe (ADR 1679)', () => {
  const stuckBy = (recipe: string, stepId: string): StuckReason | undefined => {
    const before = stuckAtEvents(recipe, { kind: 'needs_input', stepId, questions: [asked] }).slice(
      0,
      -1,
    );
    const decision = decide(
      fold(before),
      {
        kind: 'finish',
        batchId,
        stepId,
        attempt: 1,
        ending: { kind: 'needs_input', questions: [asked] },
      },
      context,
    );
    const stuck = decision.kind === 'accepted' ? decision.events.at(-1) : undefined;
    return stuck?.type === 'batch.stuck' ? stuck.reason : undefined;
  };

  it('is marked as a recipe choice when the step that asked chooses the recipe', () => {
    assert.deepEqual(stuckBy('choose', 'pick'), choosing);
  });

  it('is not marked when the step that asked chooses nothing', () => {
    assert.deepEqual(stuckBy('pint', 'plan'), {
      kind: 'needs_input',
      stepId: 'plan',
      questions: [asked],
    });
  });
});

describe('the lines of a recipe choice show no note (ADR 1679)', () => {
  const plain: StuckReason = { kind: 'needs_input', stepId: 'plan', questions: [asked] };

  it('shows the recipe to choose and no note in the form and in the line to type', () => {
    assert.deepEqual(answerFormsOf(choosing), ['"<recipe>"']);
    const [line, ...others] = stuckLines(choosing, ['answer'], '100');
    assert.equal(line?.command, 'foedrum answer 100 "<recipe>"');
    assert.equal(others.length, 0);
  });

  it('shows the note at a question that is not a recipe choice', () => {
    assert.deepEqual(answerFormsOf(plain), ['"<answer 1>" [--note "<text>"]']);
    assert.equal(
      stuckLines(plain, ['answer'], '100')[0]?.command,
      'foedrum answer 100 "<answer 1>" [--note "<text>"]',
    );
  });
});

describe('the refusal of a note where no brewer reads the answer names the line to type (ADR 1679)', () => {
  const refused = (events: Event[], answers: { q: string; answer: string }[]): string => {
    const command: Command = {
      kind: 'answer',
      batchId,
      by: 'octocat',
      via: 'terminal',
      answers,
      note,
    };
    const decision = decide(fold(events), command, context);
    return decision.kind === 'refused' ? decision.reason : JSON.stringify(decision);
  };

  it('ends with the recipe to choose, with no note, for a recipe choice', () => {
    const events = stuckAtEvents('choose', {
      kind: 'needs_input',
      stepId: 'pick',
      questions: [asked],
    });
    assert.match(
      refused(events, [{ q: asked.q, answer: 'pint' }]),
      /; type foedrum answer \S+ "<recipe>"$/,
    );
  });

  it('ends with continue or stop for a changed order', () => {
    const events = stuckAtEvents('pint', {
      kind: 'order_changed',
      stepId: 'plan',
      changes: [{ what: 'body', by: 'stranger', at }],
      more: 0,
      upTo: at,
    });
    assert.match(
      refused(events, [{ q: ORDER_CHANGED_QUESTION, answer: 'stop' }]),
      /; type foedrum answer \S+ continue or foedrum answer \S+ stop$/,
    );
  });

  it('ends with allow or stop for a refused push', () => {
    const events = stuckAtEvents('pint', {
      kind: 'push_refused',
      stepId: 'plan',
      commit: tip,
      findings: [{ commit: tip, place: 'notes/aws.txt', line: 3, kind: 'AWS access key id' }],
      more: 0,
    });
    assert.match(
      refused(events, [{ q: PUSH_REFUSED_QUESTION, answer: 'stop' }]),
      /; type foedrum answer \S+ allow "\.\.\." or foedrum answer \S+ stop$/,
    );
  });
});

describe('the note of a choice of proposals waits only for the attempt scheduled with it (ADR 1679)', () => {
  const lesson = {
    id: 'keep-it-short',
    kind: 'rule' as const,
    text: 'keep it short',
    sources: [{ batch: 'old-1', step: 'plan', attempt: 1 }],
    repo: 'brewery',
    scope: {},
    ruleKind: 'semantic' as const,
    recipe: 'pint',
    ...WHY,
  };
  const listing: StuckReason = {
    kind: 'needs_input',
    stepId: 'plan',
    questions: [
      {
        q: 'Which proposals do you accept?',
        options: ['1. rule: keep it short (all)', 'none'],
        recommended: 'none',
        whyBlocking: 'a person accepts a proposal',
        lessons: [lesson],
      },
    ],
  };
  const resumed = eventBuilders['batch.resumed']({
    batchId,
    action: 'answer',
    accepted: [1],
    note,
  });
  const scheduled = (stepId: string) =>
    eventBuilders['step.scheduled']({ batchId, stepId, attempt: 1, deadlineAt: at });
  const waiting = (...after: Event[]) =>
    fold([...stuckAtEvents('pint', listing), resumed, ...after]).batches.get(batchId)?.answerNote;

  it('binds the note to the attempt scheduled next', () => {
    assert.deepEqual(waiting(scheduled('implement')), {
      note,
      for: { stepId: 'implement', attempt: 1 },
    });
  });

  it('binds the note to the attempt after the steps the decision skips', () => {
    const skipped = eventBuilders['step.skipped']({ batchId, stepId: 'implement' });
    assert.deepEqual(waiting(skipped, scheduled('review')), {
      note,
      for: { stepId: 'review', attempt: 1 },
    });
  });

  it('drops the note when another event comes first, so no later attempt is given it', () => {
    const onTap = eventBuilders['batch.on_tap']({ batchId });
    assert.equal(waiting(onTap), undefined);
    assert.equal(waiting(onTap, scheduled('implement')), undefined);
  });
});
