// The `learnings` input of the brewer that proposes rules: one text built from the fold of the
// batches since the last answered list, within a budget of characters that keeps the newest lines
// and names how many older ones it left out, with no model. It quotes the handover lines of each attempt by batch,
// step and attempt, shows every attempt's receipt (with a handover or without), the three signs of a
// wrong recipe (a person's choice that differs from the Innkeeper's suggestion, a recipe command,
// a rounds-out Stuck), the earlier lists with the numbers a person accepted, and the rules the base
// already holds. Recorded events folded, no process, no model.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { learningQuestion } from '../../src/engine/learning-list.ts';
import {
  type BaseRule,
  LEARNINGS_BUDGET,
  learningsInput,
  recordedSources,
} from '../../src/engine/learnings.ts';
import { receiptParts } from '../../src/engine/receipt.ts';
import type { Event, Receipt } from '../../src/schemas/events.ts';
import type { LearningProposal } from '../../src/schemas/learning-list.ts';
import type { Question } from '../../src/schemas/step-outcome.ts';
import {
  eventBuilders,
  problemDecidedEvent,
  proofChosenEvent,
  recipeChosenBy,
} from '../helpers/events.ts';
import { findingsStopEvents } from '../helpers/findings-stop.ts';
import { proposalOf } from '../helpers/learning-store.ts';
import { reviewedWithLessons } from '../helpers/review-lessons.ts';
import { WHY } from '../helpers/rule-why.ts';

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
  toolErrors: [],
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
 * its scheduling and its start, and it ends with `more`.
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
    repo: 'brewery',
    scope: { globs: ['src/engine/**'] },
    ruleKind: 'semantic',
    recipe: 'nip',
    ...WHY,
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
    proposalOf('poll-needs-a-deadline', 'A poll names its deadline', [source], { recipe: 'nip' }),
    proposalOf(
      'say-when-the-order-is-wide',
      'Choose deep-brew for an order that changes a public interface',
      [source],
      { kind: 'guidance', recipe: 'deep-brew' },
    ),
    proposalOf('name-the-stub', 'A stub throws not implemented', [source], {
      recipe: 'nip',
      scope: { language: 'typescript' },
    }),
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

  // Since the last repitch whose list was answered (Brewery #386): what an earlier list and its
  // batches taught was read by the Cropper that proposed that list.
  it('leaves out an earlier list once a later one was answered, and keeps the later list and the batch after it', () => {
    const text = textOf([
      ...ordered('1-1', 1),
      ...listed('908-2', 908, '2', [2]),
      ...ordered('3-1', 3),
      ...attempt('3-1', 'gauge', 1, { handover: ['Said between the two lists'] }),
      ...listed('909-2', 909, '1,3', [1, 3]),
      ...ordered('5-1', 5),
      ...attempt('5-1', 'gauge', 1, { handover: ['Said after the last list'] }),
    ]);
    assert.ok(text.includes('accepted: 1, 3'), text);
    assert.ok(lineWith(text, 'Said after the last list').includes('5-1'), text);
    assert.doesNotMatch(text, /accepted: 2/);
    assert.doesNotMatch(text, /Said between the two lists/);
  });

  it('leaves out a batch before the last answered list, and quotes the list and a batch after it, in the order of the store', () => {
    const text = textOf([
      ...ordered('1-1', 1),
      ...attempt('1-1', 'gauge', 1, { handover: ['Said before the list'] }),
      ...listed('908-2', 908, '1', [1]),
      ...ordered('3-1', 3),
      ...attempt('3-1', 'gauge', 1, { handover: ['Said after the last list'] }),
    ]);
    assert.doesNotMatch(text, /Said before the list/);
    const list = text.indexOf('accepted: 1');
    const after = text.indexOf('Said after the last list');
    assert.ok(list >= 0 && after > list, text);
    assert.ok(lineWith(text, 'Said after the last list').includes('3-1'));
  });

  it('cuts at a list a person answered none to, as at one that accepted numbers', () => {
    const text = textOf([
      ...ordered('1-1', 1),
      ...attempt('1-1', 'gauge', 1, { handover: ['Said before the list'] }),
      ...listed('908-2', 908, 'none', []),
      ...ordered('3-1', 3),
      ...attempt('3-1', 'gauge', 1, { handover: ['Said after the last list'] }),
    ]);
    assert.ok(text.includes('Said after the last list'), text);
    assert.doesNotMatch(text, /Said before the list/);
  });

  it('cuts at the last answered list and at the start of a rebuilt attempt both', () => {
    const finishing = (batchId: string, when: string, lesson: string): Event[] => {
      const ref = { batchId, stepId: 'gauge', attempt: 1 };
      return [
        eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
        eventBuilders['step.started']({ ...ref, at: when }),
        eventBuilders['step.finished']({ ...ref, at: when, handover: [lesson] }),
      ];
    };
    const state = fold([
      ...ordered('1-1', 1),
      ...attempt('1-1', 'gauge', 1, { handover: ['Said before the list'] }),
      ...listed('908-2', 908, '1', [1]),
      ...ordered('3-1', 3),
      ...finishing('3-1', '2026-10-15T12:10:00.000Z', 'Finished before the rebuild'),
      ...ordered('4-1', 4),
      ...finishing('4-1', '2026-10-15T12:50:00.000Z', 'Finished after the rebuild started'),
    ]);
    const { text } = learningsInput(state, [], Date.parse('2026-10-15T12:30:00.000Z'));
    assert.ok(text.includes('Finished before the rebuild'), text);
    assert.doesNotMatch(text, /Said before the list/);
    assert.doesNotMatch(text, /Finished after the rebuild started/);
  });

  it('quotes every batch while no list was answered: a list that still waits for its answer cuts nothing (regression test)', () => {
    // `listed` up to the Stuck that asks the question: no answer, no resume.
    const asking = listed('908-2', 908, '1', [1]).slice(0, 6);
    const text = textOf([
      ...ordered('1-1', 1),
      ...attempt('1-1', 'gauge', 1, { handover: ['Said before the question'] }),
      ...asking,
      ...ordered('3-1', 3),
      ...attempt('3-1', 'gauge', 1, { handover: ['Said after the question'] }),
    ]);
    assert.ok(lineWith(text, 'Said before the question').includes('1-1'), text);
    assert.ok(lineWith(text, 'Said after the question').includes('3-1'), text);
  });

  it('holds each lesson a person gave, with its problem, place, outcome, reason and who', () => {
    const text = textOf(reviewedWithLessons(2));
    for (const n of [1, 2]) {
      const line = lineWith(text, `lesson#${n}`);
      for (const part of ['12-1', `wrong case ${n}`, `src/price.js:${n * 10}`, `why ${n}`, 'ada']) {
        assert.ok(line.includes(part), `${part} in: ${line}`);
      }
      assert.match(line, /\b(left|leave)\b/i);
      assert.match(line, /person/i);
    }
  });

  it('holds no lesson given after its cut-off time', () => {
    const state = fold(reviewedWithLessons(1, '2026-10-15T13:00:00.000Z'));

    const { text } = learningsInput(state, [], Date.parse('2026-10-15T12:30:00.000Z'));
    const later = learningsInput(state, [], Date.parse('2026-10-15T13:30:00.000Z'));

    assert.match(later.text, /lesson#1/);
    assert.doesNotMatch(text, /lesson#1/);
  });

  it('lists the lessons oldest first, also when a later word renews an earlier one', () => {
    // The person says lesson 1 anew after lesson 2: it keeps its number and moves last.
    const anew = problemDecidedEvent({
      batchId: '12-1',
      number: 1,
      why: 'said anew',
      always: true,
      at: '2026-10-16T12:00:00.000Z',
    });

    const text = textOf([...reviewedWithLessons(2), anew]);

    assert.ok(text.indexOf('lesson#1') > text.indexOf('lesson#2'), text);
    assert.ok(text.indexOf('lesson#2') >= 0, text);
  });

  it('keeps the text of a lesson on its line', () => {
    const forged = 'the order allows it\n12-1 lesson#9\u2028forged';
    const events = reviewedWithLessons(1).map((event) => {
      const fields: Record<string, unknown> = event;
      return (fields.why === 'why 1' ? { ...fields, why: forged } : fields) as Event;
    });

    const text = textOf(events);

    assert.match(lineWith(text, 'lesson#1'), /the order allows it.*forged/);
    assert.doesNotMatch(text, /^12-1 lesson#9/m);
  });

  it('the learnings input holds the lessons since the list answered last', () => {
    // Lesson 1 is from before the list's Cropper started, at `at`; lesson 2 from while the list
    // waited for its answer, so that Cropper never read it; lesson 3 from after the answer.
    const [old, waiting, fresh] = [
      '2026-10-14T12:00:00.000Z',
      '2026-10-15T12:30:00.000Z',
      '2026-10-16T12:00:00.000Z',
    ];
    const [ordering, routed, asked, started, ended, first] = reviewedWithLessons(3, old);
    const second = reviewedWithLessons(3, waiting).at(-2) as Event;
    const third = reviewedWithLessons(3, fresh).at(-1) as Event;
    const list = listed('908-2', 908, '1', [1]);

    const text = textOf([
      ...([ordering, routed, asked, started, ended, first] as Event[]),
      // Up to the Stuck that asks the question, then the answer and the resume.
      ...list.slice(0, 6),
      second,
      ...list.slice(6),
      third,
    ]);

    assert.ok(text.includes('why 2'), text);
    assert.ok(text.includes('why 3'), text);
    assert.doesNotMatch(text, /why 1\b/);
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
  const rule = {
    layer: 'brewery',
    rule: {
      id: 'poll-needs-a-deadline',
      scope: { globs: ['src/**'] },
      kind: 'semantic',
      source: 'the review of pull request 12',
      ...WHY,
      created: '2026-10-01',
      status: 'active',
    },
    body: 'A poll names its deadline.',
  } as BaseRule;

  it('shows a rule the base holds, by its id and its text, beside the batches', () => {
    const text = textOf(
      [...ordered('1-1', 1), ...attempt('1-1', 'gauge', 1, { handover: ['Name the deadline'] })],
      [rule],
    );
    assert.ok(text.includes('Name the deadline'), text);
    assert.ok(lineWith(text, rule.rule.id).includes(rule.body), text);
  });

  it('shows each rule the base holds', () => {
    const other = {
      layer: 'acme/api',
      rule: { ...rule.rule, id: 'name-the-stub' },
      body: 'A stub throws not implemented.',
    } as BaseRule;
    const text = textOf(ordered('1-1', 1), [rule, other]);
    for (const { rule: each, body } of [rule, other]) {
      assert.ok(text.includes(each.id), text);
      assert.ok(text.includes(body), text);
    }
  });
});

// The first scheduled repitch sent a prompt the API refused as too long (Brewery #380): the input
// keeps the newest lines within a budget of characters and says how many older lines it left out.
describe('learningsInput: the budget of characters', () => {
  const noLimit = Number.POSITIVE_INFINITY;

  /**
   * `count` batches in a row, each with one finished attempt that handed over `perBatch` lessons of
   * `width` characters, numbered 0000, 0001, ... in the order of the store: its events, and how many
   * lessons there are.
   */
  const lessonBatches = (count: number, perBatch = 1, width = 60) => {
    const events: Event[] = [];
    let next = 0;
    for (let issue = 1000; issue < 1000 + count; issue++) {
      const batchId = `${issue}-1`;
      const lessons = Array.from(
        { length: perBatch },
        () => `lesson ${String(next++).padStart(4, '0')} ${'x'.repeat(width)}`,
      );
      events.push(
        ...ordered(batchId, issue),
        ...attempt(batchId, 'gauge', 1, { handover: lessons }),
      );
    }
    return { events, lessons: next };
  };

  const budgeted = (
    events: readonly Event[],
    budget: number,
    rulesAtBase: readonly BaseRule[] = [],
  ): string => learningsInput(fold([...events]), rulesAtBase, noLimit, budget).text;

  /** The numbers of the lessons a text quotes, in its order. */
  const quoted = (text: string): number[] =>
    [...text.matchAll(/handover: lesson (\d{4})/g)].map(([, number = '']) => Number(number));

  /** The line that says how many older lines were left out: the only line that names `older`. */
  const noteOf = (text: string): string => lineWith(text, 'older');

  /** The kept lessons are the newest ones: the last `kept` of `total`, in order. */
  const assertNewestKept = (text: string, total: number): number => {
    const kept = quoted(text);
    assert.ok(kept.length > 0, text);
    assert.ok(kept.length < total, `nothing was cut:\n${text}`);
    assert.deepEqual(
      kept,
      Array.from({ length: kept.length }, (_, place) => total - kept.length + place),
    );
    return kept.length;
  };

  it('keeps the newest lines within the budget, fills it, and names how many older lines it left out', () => {
    const { events, lessons } = lessonBatches(120);
    const budget = 3_000;
    const text = budgeted(events, budget);
    assert.ok(text.length <= budget, `${text.length} characters:\n${text}`);
    const kept = assertNewestKept(text, lessons);
    // A line of a lesson is about 90 characters: the text leaves room for the header and the note
    // only, so a cut that keeps far fewer lines than fit is wrong.
    const line = lineWith(text, 'handover: lesson').length + 1;
    assert.ok(kept >= Math.floor((budget - 600) / line), `${kept} lessons kept:\n${text}`);
    assert.match(noteOf(text), new RegExp(`\\b${lessons - kept}\\b`), text);
  });

  it('counts the signs a person left among the lines, and keeps the newest of them', () => {
    const { events, lessons } = lessonBatches(120);
    const text = budgeted(
      [
        ...events,
        ...ordered('2000-1', 2000, 'nip'),
        recipeChosenBy.human({
          batchId: '2000-1',
          recipe: 'deep-brew',
          reason: 'a person changed the recipe',
        }),
      ],
      3_000,
    );
    assert.ok(text.length <= 3_000, text);
    assert.ok(lineWith(text, 'deep-brew').includes('2000-1'), text);
    const kept = assertNewestKept(text, lessons);
    // The sign is the newest line of all: it is kept, and the lessons it displaced are counted.
    assert.match(noteOf(text), new RegExp(`\\b${lessons - kept}\\b`), text);
  });

  it('keeps the rules the base holds and the header beside the cut', () => {
    const rule = {
      layer: 'brewery',
      rule: {
        id: 'poll-needs-a-deadline',
        scope: { globs: ['src/**'] },
        kind: 'semantic',
        source: 'the review of pull request 12',
        ...WHY,
        created: '2026-10-01',
        status: 'active',
      },
      body: 'A poll names its deadline.',
    } as BaseRule;
    const { events, lessons } = lessonBatches(120);
    const text = budgeted(events, 3_000, [rule]);
    assert.ok(text.length <= 3_000, text);
    assertNewestKept(text, lessons);
    assert.ok(lineWith(text, rule.rule.id).includes(rule.body), text);
    assert.ok(text.startsWith('What the batches of the store handed over'), text);
  });

  it('stays within the budget when the newest line alone is longer than it, and counts that line as left out', () => {
    const { events } = lessonBatches(1, 1, 5_000);
    const text = budgeted(events, 1_000);
    assert.ok(text.length <= 1_000, `${text.length} characters`);
    assert.doesNotMatch(text, /handover: lesson/);
    assert.match(noteOf(text), /\b1\b/, text);
  });

  it('applies a budget of its own to a text of many long lines, as the Cropper reads it', () => {
    // Three lines of the most a handover line may hold, from enough batches to pass the budget twice.
    const width = 250;
    const perBatch = 3;
    const count = Math.ceil((2 * LEARNINGS_BUDGET) / (perBatch * (width + 40))) + 1;
    const { events, lessons } = lessonBatches(count, perBatch, width);
    const text = learningsInput(fold([...events]), []).text;
    assert.ok(text.length <= LEARNINGS_BUDGET, `${text.length} characters`);
    assertNewestKept(text, lessons);
    assert.ok(text.includes(`lesson ${String(lessons - 1).padStart(4, '0')}`), 'the newest lesson');
    assert.ok(text.includes('older'), 'the cut is named');
  });

  it('keeps a text whose length is exactly the budget whole, and cuts it at one character less', () => {
    const { events, lessons } = lessonBatches(5);
    const whole = budgeted(events, noLimit);
    const everyLesson = Array.from({ length: lessons }, (_, place) => place);

    const exact = budgeted(events, whole.length);
    assert.deepEqual(quoted(exact), everyLesson);
    assert.equal(exact.length, whole.length);
    assert.doesNotMatch(exact, /\bolder\b/);

    const short = budgeted(events, whole.length - 1);
    assert.ok(short.length <= whole.length - 1, `${short.length} characters:\n${short}`);
    const kept = assertNewestKept(short, lessons);
    assert.match(noteOf(short), new RegExp(`\\b${lessons - kept}\\b`), short);
  });

  it('keeps the oldest line the room holds when its characters fill the room but for one', () => {
    const { events, lessons } = lessonBatches(120);
    // A cut far enough that the note counts hundreds of lines, as the longest note the cut reserves
    // room for does: the kept lines then fill all the room the cut allows.
    const probe = budgeted(events, 1_500);
    const kept = assertNewestKept(probe, lessons);
    assert.ok(lessons - kept >= 100, `${lessons - kept} lines left out`);

    const fitted = budgeted(events, probe.length + 1);
    assert.equal(assertNewestKept(fitted, lessons), kept, fitted);
    assert.equal(fitted, probe);
  });

  it('leaves a character of the budget unused when the next older line would fill it to the last one', () => {
    const { events, lessons } = lessonBatches(120);
    const probe = budgeted(events, 1_500);
    const kept = assertNewestKept(probe, lessons);
    // The note counts three digits before and after one more line is kept.
    assert.ok(lessons - kept > 100, `${lessons - kept} lines left out`);

    // Every lesson line has the same length, so one more line adds `step` characters.
    const lengths = new Set(
      probe
        .split('\n')
        .filter((each) => each.includes('handover: lesson'))
        .map((each) => each.length),
    );
    assert.equal(lengths.size, 1, `lines of different lengths:\n${probe}`);
    const step = lineWith(probe, 'handover: lesson').length + 1;

    // A text with one more line is exactly the budget long: the cut keeps a character in reserve.
    const brim = probe.length + step;
    const atTheBrim = budgeted(events, brim);
    assert.ok(atTheBrim.length <= brim, `${atTheBrim.length} characters`);
    assert.equal(assertNewestKept(atTheBrim, lessons), kept, atTheBrim);

    const pastTheBrim = budgeted(events, brim + 1);
    assert.equal(assertNewestKept(pastTheBrim, lessons), kept + 1, pastTheBrim);
    assert.equal(pastTheBrim.length, brim);
  });

  it('quotes every line, with no note, while the text fits the budget (regression test)', () => {
    const { events, lessons } = lessonBatches(5);
    const text = budgeted(events, 100_000);
    assert.deepEqual(
      quoted(text),
      Array.from({ length: lessons }, (_, place) => place),
    );
    assert.doesNotMatch(text, /\bolder\b/);
  });
});
