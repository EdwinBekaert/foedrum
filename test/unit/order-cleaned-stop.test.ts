// The stop of a claimed issue whose text Foedrum cleaned (ADR 1729), in the schema and in decide: the
// Stuck reason holds either a secret or cleaned text; the command that parks the batch writes the
// stop before the edits and again once they are done; and the answers are continue and stop, where
// continue records the parts that passed. Through the schema, decide and the fold; no store, no process.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { ORDER_CLEANED_QUESTION, ORDER_SECRET_QUESTION } from '../../src/engine/order-secrets.ts';
import { answerFormsOf } from '../../src/engine/stuck-text.ts';
import { type Event, StuckReason } from '../../src/schemas/events.ts';

import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import { cleanedReason, cleaningOf, shownPart } from '../helpers/order-cleaning.ts';
import { checkedAt, commentPart, finding, issuePart, minute } from '../helpers/order-secrets.ts';
import { stuckAtEvents } from '../helpers/stuck-events.ts';

const at = '2026-10-15T12:00:00.000Z';
const recipes = fakeRecipes({ pint: fakeRecipe({ steps: ['plan', 'implement'] }) });
const context: Context = { now: new Date(at), reminderMs: 48 * hour, routingMs: hour, recipes };
const batchId = '100-1';
const secret: Extract<StuckReason, { kind: 'sanitize' }> = {
  kind: 'sanitize',
  stepId: 'plan',
  found: [finding(issuePart, 3, 'GitHub token')],
  more: 0,
};

/** The batch of issue 100 with its first attempt scheduled and not started: the gate's moment. */
const scheduled = (): Event[] => [
  eventBuilders['batch.ordered']({ batchId, order: { issue: 100 }, routeBy: at }),
  recipeChosenBy.label({ batchId, recipe: 'pint', reason: 'label' }),
  eventBuilders['step.scheduled']({ batchId, stepId: 'plan', attempt: 1, deadlineAt: at }),
];

describe('the Stuck reason on sanitize', () => {
  it('holds cleaned text and no secret, or a secret and no cleaned text', () => {
    assert.ok(StuckReason.safeParse(cleanedReason()).success);
    assert.ok(StuckReason.safeParse(secret).success);
  });

  it('refuses a reason with neither, naming found', () => {
    const neither = StuckReason.safeParse({ ...secret, found: [] });
    assert.ok(!neither.success);
    assert.deepStrictEqual(neither.error.issues[0]?.path, ['found']);
  });

  it('refuses a reason with both, naming found, and accepts it without the secret', () => {
    const both = { ...cleanedReason(), found: secret.found };
    const refused = StuckReason.safeParse(both);
    assert.ok(!refused.success);
    assert.deepStrictEqual(refused.error.issues[0]?.path, ['found']);
    assert.ok(StuckReason.safeParse({ ...both, found: [] }).success);
  });

  it('refuses more lines of a part than a stop shows, naming them, and accepts the most', () => {
    const lines = (count: number) => Array.from({ length: count }, (_, n) => `line ${n}`);
    const over = cleanedReason({ parts: [shownPart(commentPart(501), { before: lines(6) })] });
    const refused = StuckReason.safeParse(over);
    assert.ok(!refused.success);
    assert.deepStrictEqual(refused.error.issues[0]?.path, ['cleaning', 'parts', 0, 'before']);
    const most = cleanedReason({ parts: [shownPart(commentPart(501), { before: lines(5) })] });
    assert.ok(StuckReason.safeParse(most).success);
  });

  it('refuses a line longer than a stop shows, naming it, and accepts the longest', () => {
    const longest = (length: number) =>
      cleanedReason({ parts: [shownPart(commentPart(501), { after: ['x'.repeat(length)] })] });
    const refused = StuckReason.safeParse(longest(201));
    assert.ok(!refused.success);
    assert.deepStrictEqual(refused.error.issues[0]?.path, ['cleaning', 'parts', 0, 'after', 0]);
    assert.ok(StuckReason.safeParse(longest(200)).success);
  });

  it('refuses a stop that shows no part', () => {
    const refused = StuckReason.safeParse(cleanedReason({ parts: [] }));
    assert.ok(!refused.success);
    assert.deepStrictEqual(refused.error.issues[0]?.path, ['cleaning', 'parts']);
  });
});

describe('decide sanitize: the stop on cleaned text', () => {
  const cleaned: Command = {
    kind: 'sanitize',
    batchId,
    stepId: 'plan',
    attempt: 1,
    found: [],
    more: 0,
    cleaning: cleaningOf({ checked: [checkedAt(issuePart, minute(1))] }),
  };
  const stuckReason = (events: Event[], command: Command = cleaned) => {
    const decision = decide(fold(events), command, context);
    return decision.kind === 'accepted' ? decision.events : decision.reason;
  };

  it('sticks the batch with the cleaned parts and what passed, offering the answer and the cancel', () => {
    const [stuck] = stuckReason(scheduled());
    assert.ok(typeof stuck === 'object' && stuck.type === 'batch.stuck');
    assert.deepStrictEqual(stuck.reason, {
      kind: 'sanitize',
      stepId: 'plan',
      found: [],
      more: 0,
      cleaning: cleaningOf({ checked: [checkedAt(issuePart, minute(1))] }),
    });
    assert.deepStrictEqual(stuck.options, ['answer', 'cancel']);
  });

  it('writes the stop again once the edits are done, in place of the first, on the same attempt', () => {
    const first = cleanedReason({ checked: [] });
    const [stuck] = stuckReason(stuckAtEvents('pint', first));
    assert.ok(typeof stuck === 'object' && stuck.type === 'batch.stuck');
    assert.deepStrictEqual(stuck.reason, {
      ...first,
      cleaning: cleaningOf({ checked: [checkedAt(issuePart, minute(1))] }),
    });
  });

  it('refuses to write it again over a stop on a secret', () => {
    assert.match(
      String(stuckReason(stuckAtEvents('pint', secret))),
      /is stuck; sanitize needs it brewing/,
    );
  });

  it("refuses to write it again over another step's stop", () => {
    const other = stuckAtEvents('pint', cleanedReason({}, 'implement'));
    assert.match(String(stuckReason(other)), /is stuck; sanitize needs it brewing/);
  });

  it('refuses a stop on a secret over a stop on cleaned text', () => {
    const events = stuckAtEvents('pint', cleanedReason());
    const found: Command = { ...cleaned, found: secret.found, more: 0 };
    const { cleaning: _, ...ofSecret } = found as Extract<Command, { kind: 'sanitize' }>;
    assert.match(String(stuckReason(events, ofSecret)), /is stuck; sanitize needs it brewing/);
  });
});

describe('decide answer: the two answers to a stop on cleaned text', () => {
  const answered = (reason = cleanedReason(), word = 'continue', q = ORDER_CLEANED_QUESTION) =>
    decide(
      fold(stuckAtEvents('pint', reason)),
      { kind: 'answer', batchId, by: 'octocat', via: 'terminal', answers: [{ q, answer: word }] },
      context,
    );
  const typesOf = (reason = cleanedReason(), word = 'continue') => {
    const decision = answered(reason, word);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    return decision.kind === 'accepted' ? decision.events : [];
  };

  it('names continue and stop as the words to type', () => {
    assert.deepStrictEqual(answerFormsOf(cleanedReason()), ['continue', 'stop']);
  });

  it('continue schedules the step, then records the parts that passed as checked, as Foedrum left them', () => {
    const checked = [checkedAt(issuePart, minute(1)), checkedAt(commentPart(501), minute(30))];
    const events = typesOf(cleanedReason({ checked }));
    assert.deepStrictEqual(
      events.slice(0, 2).map(({ type }) => type),
      ['batch.resumed', 'step.scheduled'],
    );
    assert.deepStrictEqual(events.at(-1), { type: 'order.checked', batchId, parts: checked });
  });

  it('continue records nothing when nothing passed: the issue is checked again', () => {
    const types = typesOf(cleanedReason({ checked: [] })).map(({ type }) => type);
    assert.deepStrictEqual(types.slice(0, 2), ['batch.resumed', 'step.scheduled']);
    assert.ok(!types.includes('order.checked'), types.join(', '));
  });

  it('stop ends the batch as a cancel does', () => {
    assert.deepStrictEqual(
      typesOf(cleanedReason(), 'stop').map(({ type }) => type),
      ['batch.cancelled'],
    );
  });

  it('refuses keep, which judges a finding no secret, naming the words to type', () => {
    const decision = answered(cleanedReason(), 'keep');
    assert.equal(decision.kind, 'refused', JSON.stringify(decision));
    const reason = decision.kind === 'refused' ? decision.reason : '';
    assert.match(
      reason,
      /^type foedrum answer \S+ continue or foedrum answer \S+ stop, not "keep"$/,
    );
  });

  it('refuses the question of a secret, and names the one it asks', () => {
    const decision = answered(cleanedReason(), 'continue', ORDER_SECRET_QUESTION);
    assert.equal(decision.kind, 'refused', JSON.stringify(decision));
    assert.ok(decision.kind === 'refused' && decision.reason.includes(ORDER_CLEANED_QUESTION));
  });

  it('refuses the question of cleaned text at a stop on a secret, and still takes keep there', () => {
    const wrong = answered(secret, 'continue', ORDER_CLEANED_QUESTION);
    assert.equal(wrong.kind, 'refused', JSON.stringify(wrong));
    assert.ok(wrong.kind === 'refused' && wrong.reason.includes(ORDER_SECRET_QUESTION));
    const kept = answered(secret, 'keep', ORDER_SECRET_QUESTION);
    assert.equal(kept.kind, 'accepted', JSON.stringify(kept));
  });
});
