// The `learnings` input of the brewer that proposes rules: one text built from the fold of every
// batch the store holds, with no model. It quotes the handover lines of each attempt by batch,
// step and attempt, shows every attempt's receipt (with a handover or without), the three signs of a
// wrong recipe (a person's choice that differs from the Innkeeper's suggestion, a recipe command,
// a rounds-out Stuck), the earlier lists with the numbers a person accepted, and the rules the base
// already holds. Recorded events folded, no process, no model.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { learningQuestion } from '../../src/engine/learning-list.ts';
import { type BaseRule, learningsInput, recordedSources } from '../../src/engine/learnings.ts';
import { receiptParts } from '../../src/engine/receipt.ts';
import type { Event, Receipt } from '../../src/schemas/events.ts';
import type { LearningProposal } from '../../src/schemas/learning-list.ts';
import type { Question } from '../../src/schemas/step-outcome.ts';
import { eventBuilders, proofChosenEvent, recipeChosenBy } from '../helpers/events.ts';
import { findingsStopEvents } from '../helpers/findings-stop.ts';

const at = '2026-10-15T12:00:00.000Z';

const textOf = (events: readonly Event[], rulesAtBase: readonly BaseRule[] = []): string =>
  learningsInput(fold([...events]), rulesAtBase).text;

/** The first line of `text` that holds `needle`: the line a fact is stated on. */
const lineWith = (text: string, needle: string): string => {
  const line = text.split('\n').find((each) => each.includes(needle));
  assert.ok(line !== undefined, `no line holds ${JSON.stringify(needle)} in:\n${text}`);
  return line;
};

const receiptOf = (turns: number): Receipt => ({
  complete: true,
  durationMs: 4_000,
  turns,
  edits: 1,
  toolErrors: 0,
  denied: [],
});

/** The order of batch `batchId` of issue `issue`, with the recipe its label named. */
const ordered = (batchId: string, issue: number, recipe = 'pint'): Event[] => [
  eventBuilders['batch.ordered']({ batchId, order: { issue }, routeBy: at }),
  recipeChosenBy.label({ batchId, recipe, reason: 'label' }),
];

/** Attempt `attempt` of `stepId` in `batchId`, scheduled, started and finished with `more`. */
const attempt = (
  batchId: string,
  stepId: string,
  n: number,
  more: { handover?: string[]; receipt?: Receipt } = {},
): Event[] => {
  const ref = { batchId, stepId, attempt: n };
  return [
    eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
    eventBuilders['step.started']({ ...ref, at }),
    eventBuilders['step.finished']({ ...ref, at, ...more }),
  ];
};

/**
 * Attempt `n` of `stepId` in `batchId` as a prove attempt: its choice of a proof is recorded between
 * its scheduling and its start (ADR 1192e), and it ends with `more`.
 */
const proving = (
  batchId: string,
  stepId: string,
  n: number,
  more: { handover?: string[]; receipt?: Receipt } = {},
): Event[] => {
  const ref = { batchId, stepId, attempt: n };
  return [
    eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
    proofChosenEvent({ ...ref, proposal: 'poll-needs-a-deadline' }),
    eventBuilders['step.started']({ ...ref, at }),
    eventBuilders['step.finished']({
      ...ref,
      at,
      houseYeast: { selected: ['waits'], cut: [], invalid: [] },
      ...more,
    }),
  ];
};

const stuckOn = (batchId: string, stepId: string, question: Question): Event =>
  eventBuilders['batch.stuck']({
    batchId,
    reason: { kind: 'needs_input', stepId, questions: [question] },
    options: ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'],
    remindAt: at,
    at,
  });

describe('learningsInput: handovers', () => {
  const events = [
    ...ordered('1-1', 1),
    ...attempt('1-1', 'gauge', 1, { handover: ['Name every stub in the order'] }),
    ...attempt('1-1', 'gauge', 2, { handover: ['Pin a refusal with its message'] }),
    ...attempt('1-1', 'brew', 1, { handover: ['Read the order twice'] }),
    ...ordered('2-1', 2),
    ...attempt('2-1', 'gauge', 1, { handover: ['Build a key at run time'] }),
  ];

  it('quotes each handover line on a line of its own, with its batch, step and attempt', () => {
    const text = textOf(events);
    const cases: [string, string, string][] = [
      ['Name every stub in the order', '1-1', 'gauge#1'],
      ['Pin a refusal with its message', '1-1', 'gauge#2'],
      ['Read the order twice', '1-1', 'brew#1'],
      ['Build a key at run time', '2-1', 'gauge#1'],
    ];
    for (const [lesson, batchId, place] of cases) {
      const line = lineWith(text, lesson);
      assert.ok(line.includes(batchId), `${lesson}: ${line}`);
      assert.ok(line.includes(place), `${lesson}: ${line}`);
    }
  });

  const placeIn = (text: string, lesson: string): number => {
    const found = text.indexOf(lesson);
    assert.ok(found >= 0, `${lesson} in:\n${text}`);
    return found;
  };

  it('orders the lines by batch, then step, with the events of two batches and two steps interleaved', () => {
    // Event order is 2-1's gauge, 1-1's gauge, 1-1's brew, 1-1's second gauge attempt.
    const text = textOf([
      ...ordered('1-1', 1),
      ...ordered('2-1', 2),
      ...attempt('2-1', 'gauge', 1, { handover: ['Build a key at run time'] }),
      ...attempt('1-1', 'gauge', 1, { handover: ['Name every stub in the order'] }),
      ...attempt('1-1', 'brew', 1, { handover: ['Read the order twice'] }),
      ...attempt('1-1', 'gauge', 2, { handover: ['Pin a refusal with its message'] }),
    ]);
    const order = [
      'Name every stub in the order',
      'Pin a refusal with its message',
      'Read the order twice',
      'Build a key at run time',
    ].map((lesson) => placeIn(text, lesson));
    assert.deepEqual(
      order,
      [...order].sort((a, b) => a - b),
    );
  });

  it('orders the attempts of a step by their number, whichever was recorded first', () => {
    const text = textOf([
      ...ordered('1-1', 1),
      ...attempt('1-1', 'gauge', 2, { handover: ['Pin a refusal with its message'] }),
      ...attempt('1-1', 'gauge', 1, { handover: ['Name every stub in the order'] }),
    ]);
    assert.ok(
      placeIn(text, 'Name every stub in the order') <
        placeIn(text, 'Pin a refusal with its message'),
      text,
    );
  });

  it('lists a line that a later attempt of its step left as it was once', () => {
    const lesson = 'Resume a session after a turn overrun';
    const text = textOf([
      ...ordered('1-1', 1),
      ...attempt('1-1', 'gauge', 1, { handover: [lesson] }),
      ...attempt('1-1', 'gauge', 2, { handover: [lesson] }),
    ]);
    assert.equal(text.split(lesson).length - 1, 1, text);
    assert.ok(lineWith(text, lesson).includes('gauge#1'));
  });
});

describe('learningsInput: receipts', () => {
  it("shows the receipt of an attempt that wrote no handover, on a line with the attempt's place", () => {
    const receipt = receiptOf(7);
    const text = textOf([...ordered('1-1', 1), ...attempt('1-1', 'tidy', 1, { receipt })]);
    const line = lineWith(text, 'tidy#1');
    assert.ok(line.includes('1-1'), line);
    for (const part of receiptParts(receipt, undefined)) assert.ok(line.includes(part), line);
  });

  it('shows the receipt of an attempt that wrote a handover, as it does one that wrote none', () => {
    const receipt = receiptOf(3);
    const text = textOf([
      ...ordered('1-1', 1),
      ...attempt('1-1', 'gauge', 1, { receipt, handover: ['Pin each stub with a test'] }),
    ]);
    const line = text
      .split('\n')
      .find((each) => each.includes('gauge#1') && each.includes('3 turns'));
    assert.ok(line !== undefined, text);
    assert.ok(text.includes('Pin each stub with a test'), text);
  });

  it('shows the receipt of each attempt of a step, one line each', () => {
    const text = textOf([
      ...ordered('1-1', 1),
      ...attempt('1-1', 'tidy', 1, { receipt: receiptOf(11) }),
      ...attempt('1-1', 'tidy', 2, { receipt: receiptOf(12) }),
    ]);
    assert.ok(lineWith(text, '11 turns').includes('tidy#1'));
    assert.ok(lineWith(text, '12 turns').includes('tidy#2'));
  });
});

describe('learningsInput: prove attempts (ADR 1192e)', () => {
  it('leaves out the handover, receipt and house-yeast line of a prove attempt, and keeps those beside it', () => {
    const text = textOf([
      ...ordered('1-1', 1),
      ...attempt('1-1', 'gauge', 1, {
        handover: ['Name every stub in the order'],
        receipt: receiptOf(5),
      }),
      ...proving('1-1', 'prove', 1, {
        handover: ['Prove the rule by its source'],
        receipt: receiptOf(9),
      }),
    ]);
    assert.ok(lineWith(text, 'Name every stub in the order').includes('gauge#1'), text);
    assert.ok(lineWith(text, '5 turns').includes('gauge#1'), text);
    assert.doesNotMatch(text, /Prove the rule by its source/);
    assert.doesNotMatch(text, /prove#1/);
    assert.doesNotMatch(text, /9 turns/);
  });

  it('leaves out a prove attempt of a batch whose other attempts are quoted', () => {
    const text = textOf([
      ...ordered('1-1', 1),
      ...proving('1-1', 'prove', 1, { handover: ['Prove the first rule'] }),
      ...attempt('1-1', 'act', 1, { handover: ['Write the rule file'] }),
      ...proving('1-1', 'prove', 2, { handover: ['Prove the second rule'] }),
    ]);
    assert.ok(lineWith(text, 'Write the rule file').includes('act#1'), text);
    assert.doesNotMatch(text, /Prove the (first|second) rule/);
  });
});

describe('recordedSources: a prove attempt is no source (ADR 1192e)', () => {
  const cited = (batch: string, step: string) => ({ batch, step, attempt: 1 });
  const wide: LearningProposal = {
    id: 'wide',
    kind: 'rule',
    text: 'A poll names its deadline',
    scope: 'src/engine',
    recipe: 'nip',
    sources: [cited('1-1', 'taste'), cited('1-1', 'prove'), cited('2-1', 'taste')],
  };

  it('keeps the sources of the attempts a batch ran, and drops the one of a prove attempt', () => {
    const state = fold([
      ...ordered('1-1', 1),
      ...attempt('1-1', 'taste', 1),
      ...proving('1-1', 'prove', 1),
      ...ordered('2-1', 2),
      ...attempt('2-1', 'taste', 1),
    ]);
    assert.deepEqual(recordedSources(state, [wide]), [
      { ...wide, sources: [cited('1-1', 'taste'), cited('2-1', 'taste')] },
    ]);
  });
});

describe('learningsInput: the three signs', () => {
  const innkeeper: Question = {
    q: 'Which recipe fits this order?',
    options: ['nip', 'stout'],
    recommended: 'nip',
    whyBlocking: 'The order spans two modules',
  };
  /** A batch whose Innkeeper suggested `nip` and whose person chose `chosen`. */
  const asked = (chosen: string): Event[] => [
    eventBuilders['batch.ordered']({ batchId: '3-1', order: { issue: 3 }, routeBy: at }),
    eventBuilders['step.scheduled']({ batchId: '3-1', stepId: 'innkeeper', deadlineAt: at }),
    eventBuilders['step.started']({ batchId: '3-1', stepId: 'innkeeper', at }),
    eventBuilders['step.finished']({
      batchId: '3-1',
      stepId: 'innkeeper',
      attempt: 1,
      at,
      outcome: { kind: 'needs_input', questions: [innkeeper] },
      handover: ['Ask which modules the order touches'],
    }),
    stuckOn('3-1', 'innkeeper', innkeeper),
    eventBuilders['input.received']({
      batchId: '3-1',
      stepId: 'innkeeper',
      answers: [{ q: innkeeper.q, answer: chosen }],
    }),
    recipeChosenBy.human({
      batchId: '3-1',
      recipe: chosen,
      reason: `the answer at innkeeper: ${chosen}`,
      askedBy: 'innkeeper',
      suggested: 'nip',
    }),
    eventBuilders['batch.resumed']({ batchId: '3-1', action: 'answer' }),
  ];

  it("shows a person's choice that differs from the Innkeeper's suggestion, with what was offered", () => {
    const text = textOf(asked('deep-brew'));
    // The offered set holds no 'deep-brew', so a line that does is the sign's own.
    const line = lineWith(text, 'deep-brew');
    assert.ok(line.includes('3-1'), line);
    assert.ok(line.includes('nip'), line);
    assert.ok(text.includes(innkeeper.q), text);
    // The offered set: a recipe nobody chose appears only there.
    assert.ok(text.includes('stout'), text);
  });

  it("shows no sign for a choice that agrees with the Innkeeper's suggestion", () => {
    const text = textOf(asked('nip'));
    assert.ok(text.includes('Ask which modules the order touches'), text);
    assert.doesNotMatch(text, /stout/);
  });

  it('shows a recipe command: a person changing the recipe the label named', () => {
    const text = textOf([
      ...ordered('4-1', 4, 'nip'),
      recipeChosenBy.human({
        batchId: '4-1',
        recipe: 'deep-brew',
        reason: 'a person changed the recipe',
      }),
      ...attempt('4-1', 'brew', 1, { handover: ['Check the recipe against the order'] }),
    ]);
    const line = lineWith(text, 'deep-brew');
    assert.ok(line.includes('4-1'), line);
    assert.ok(line.includes('nip'), line);
  });

  it('shows a rounds-out Stuck with its step and the findings left open, after a later resume', () => {
    const text = textOf([
      ...findingsStopEvents({ batchId: '5-1', recipe: 'pint' }),
      eventBuilders['batch.resumed']({ batchId: '5-1', action: 'retry' }),
    ]);
    const line = lineWith(text, 'the poll has no deadline');
    assert.ok(line.includes('5-1'), line);
    assert.ok(line.includes('taste'), line);
    assert.ok(text.includes('the helper has a long name'), text);
  });

  it('shows no sign for a Stuck that is no rounds-out one, though its batch is quoted', () => {
    const text = textOf([
      ...ordered('6-1', 6),
      ...attempt('6-1', 'gauge', 1, { handover: ['Quote the order word for word'] }),
      eventBuilders['batch.stuck']({
        batchId: '6-1',
        reason: {
          kind: 'blocked',
          stepId: 'gauge',
          blockerKind: 'findings',
          summary: 'the unrelated blocker nobody counts',
        },
        options: ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'],
        remindAt: at,
        at,
      }),
    ]);
    assert.ok(text.includes('Quote the order word for word'), text);
    assert.doesNotMatch(text, /unrelated blocker/);
  });
});

describe('learningsInput: earlier lists', () => {
  const source = { batch: '908-1', step: 'taste', attempt: 1 };
  const proposed: LearningProposal[] = [
    {
      id: 'poll-needs-a-deadline',
      kind: 'rule',
      text: 'A poll names its deadline',
      scope: 'src/engine',
      recipe: 'nip',
      sources: [source],
    },
    {
      id: 'say-when-the-order-is-wide',
      kind: 'guidance',
      text: 'Choose deep-brew for an order that changes a public interface',
      scope: 'recipes',
      recipe: 'deep-brew',
      sources: [source],
    },
    {
      id: 'name-the-stub',
      kind: 'rule',
      text: 'A stub throws not implemented',
      scope: 'test',
      recipe: 'nip',
      sources: [source],
    },
  ];
  const question = learningQuestion(proposed);
  /** An answered list: batch `batchId` of the learning recipe, whose person accepted `numbers`. */
  const listed = (batchId: string, issue: number, answer: string, numbers: number[]): Event[] => [
    ...ordered(batchId, issue, 'learn'),
    eventBuilders['step.scheduled']({ batchId, stepId: 'crop', attempt: 1, deadlineAt: at }),
    eventBuilders['step.started']({ batchId, stepId: 'crop', attempt: 1, at }),
    eventBuilders['step.finished']({
      batchId,
      stepId: 'crop',
      attempt: 1,
      at,
      outcome: { kind: 'needs_input', questions: [question] },
    }),
    stuckOn(batchId, 'crop', question),
    eventBuilders['input.received']({
      batchId,
      stepId: 'crop',
      answers: [{ q: question.q, answer }],
    }),
    eventBuilders['batch.resumed']({ batchId, action: 'answer', accepted: numbers }),
  ];

  it('shows the proposals of a list as the question numbered them, with the numbers accepted', () => {
    const text = textOf(listed('908-2', 908, '1,3', [1, 3]));
    for (const option of question.options.slice(0, -1)) assert.ok(text.includes(option), option);
    assert.ok(text.includes('accepted: 1, 3'), text);
  });

  it('shows a list a person answered none to, as one that accepted no number', () => {
    const text = textOf(listed('908-2', 908, 'none', []));
    assert.ok(text.includes(question.options[0] ?? ''), text);
    assert.ok(text.includes('accepted: none'), text);
  });

  it('keeps the numbers of each earlier list, in the order of the batches that held them, not of the answers', () => {
    // 909-2 was answered before 908-2, though the store holds 908-2 first.
    const first = listed('908-2', 908, '2', [2]);
    const second = listed('909-2', 909, '1,3', [1, 3]);
    const text = textOf([...first.slice(0, 2), ...second, ...first.slice(2)]);
    const earlier = text.indexOf('accepted: 2');
    const later = text.indexOf('accepted: 1, 3');
    assert.ok(earlier >= 0 && later > earlier, text);
  });

  it('quotes a batch before a list, the list, and a batch after the last list, in the order of the store', () => {
    const text = textOf([
      ...ordered('1-1', 1),
      ...attempt('1-1', 'gauge', 1, { handover: ['Said before the list'] }),
      ...listed('908-2', 908, '1', [1]),
      ...ordered('3-1', 3),
      ...attempt('3-1', 'gauge', 1, { handover: ['Said after the last list'] }),
    ]);
    const before = text.indexOf('Said before the list');
    const list = text.indexOf('accepted: 1');
    const after = text.indexOf('Said after the last list');
    assert.ok(before >= 0 && list > before && after > list, text);
    assert.ok(lineWith(text, 'Said after the last list').includes('3-1'));
  });

  it("folds an answered list's batch as it did: brewing again, with the answer as its step's input (regression test)", () => {
    const batch = fold(listed('908-2', 908, '1,3', [1, 3])).batches.get('908-2');
    assert.ok(batch);
    assert.equal(batch.lane.kind, 'brewing');
    const answers = batch.steps.get('crop')?.inputs.flatMap((input) => input.answers);
    assert.deepEqual(answers, [{ q: question.q, answer: '1,3' }]);
  });
});

describe('learningsInput: rules at base', () => {
  const rule: BaseRule = {
    rule: {
      id: 'poll-needs-a-deadline',
      scope: { globs: ['src/**'] },
      kind: 'semantic',
      source: 'the review of pull request 12',
      created: '2026-10-01',
      status: 'active',
    },
    body: 'A poll names its deadline.',
  };

  it('shows a rule the base holds, by its id and its text, beside the batches', () => {
    const text = textOf(
      [...ordered('1-1', 1), ...attempt('1-1', 'gauge', 1, { handover: ['Name the deadline'] })],
      [rule],
    );
    assert.ok(text.includes('Name the deadline'), text);
    assert.ok(lineWith(text, rule.rule.id).includes(rule.body), text);
  });

  it('shows each rule the base holds', () => {
    const other: BaseRule = {
      rule: { ...rule.rule, id: 'name-the-stub' },
      body: 'A stub throws not implemented.',
    };
    const text = textOf(ordered('1-1', 1), [rule, other]);
    for (const { rule: each, body } of [rule, other]) {
      assert.ok(text.includes(each.id), text);
      assert.ok(text.includes(body), text);
    }
  });
});
