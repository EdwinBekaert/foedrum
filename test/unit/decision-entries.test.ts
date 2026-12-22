// Which events put an entry on the batch's decisions and which only steer the engine, and how the
// list reads: an answer to a question no brewer asked, an answer to a verdict, an answer that accepts
// proposals and an input while the batch is not Stuck add none; every kind of entry shows on the
// status comment's Decisions section and a note-less rewind shows on neither list as a decision.
// The batch is folded from its events; no attempt starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decisionsOf } from '../../src/brewers/attempt-notes.ts';
import { decisionLines } from '../../src/engine/decision-lines.ts';
import type { Event } from '../../src/schemas/events.ts';
import { answering, asking, cache, store } from '../helpers/decision-events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { attemptOf, batchOf, deadlineAt, rewoundTo } from '../helpers/rewind-events.ts';

const options = ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'] as const;

/** The batch Stuck on a verdict question of `check`. */
const verdictStop = (): Event[] => [
  ...attemptOf('check', 1),
  eventBuilders['batch.stuck']({
    batchId: '12-1',
    reason: {
      kind: 'needs_input',
      stepId: 'check',
      questions: [{ ...cache }],
      choosesVerdict: true,
    },
    options: [...options],
    remindAt: deadlineAt,
  }),
];

describe('what an answer adds to the decisions of the batch', () => {
  it('adds nothing for an answer to a question the stop did not ask', () => {
    const events = [
      ...asking('implement', 1, [cache]),
      ...answering('implement', [{ q: store.q, answer: 'memory' }]),
    ];
    assert.equal(batchOf(events).decisions, undefined);
  });

  it('adds only the answers to questions the stop asked, in the order given', () => {
    const events = [
      ...asking('implement', 1, [cache, store]),
      ...answering('implement', [
        { q: store.q, answer: 'memory' },
        { q: 'Is it a question the stop never asked?', answer: 'no' },
        { q: cache.q, answer: 'direct' },
      ]),
    ];
    assert.deepEqual(
      (batchOf(events).decisions ?? []).map((entry) =>
        entry.how === 'answer' ? entry.answer : '',
      ),
      ['memory', 'direct'],
    );
  });

  it('adds nothing for an answer to a verdict, which only steers the engine', () => {
    const events = [
      ...verdictStop(),
      ...answering('check', [{ q: cache.q, answer: 'direct' }], { note: 'Close it' }),
    ];
    // The note is the person's own words, so it is still a decision.
    assert.deepEqual(
      (batchOf(events).decisions ?? []).map((entry) => entry.how),
      ['answer-note'],
    );
  });

  it('adds nothing for an input that comes while the batch is not Stuck', () => {
    const events = [
      ...attemptOf('implement', 1),
      eventBuilders['input.received']({
        batchId: '12-1',
        stepId: 'implement',
        by: 'octocat',
        via: 'terminal',
        answers: [{ q: cache.q, answer: 'direct' }],
      }),
    ];
    assert.equal(batchOf(events).decisions, undefined);
  });

  it('adds no answer for an answer that accepts proposals, and keeps its note', () => {
    const events = [
      ...asking('implement', 1, [cache]),
      eventBuilders['input.received']({
        batchId: '12-1',
        stepId: 'implement',
        by: 'octocat',
        via: 'terminal',
        answers: [{ q: cache.q, answer: 'direct' }],
      }),
      eventBuilders['batch.resumed']({
        batchId: '12-1',
        by: 'octocat',
        via: 'terminal',
        action: 'answer',
        accepted: [1],
        note: 'Take the first one',
      }),
    ];
    assert.deepEqual(
      (batchOf(events).decisions ?? []).map((entry) => entry.how),
      ['answer-note'],
    );
  });

  it('keeps an answer from reaching the next resume: each resume takes its own', () => {
    const events = [
      ...asking('implement', 1, [cache]),
      ...answering('implement', [{ q: cache.q, answer: 'direct' }]),
      ...attemptOf('implement', 2),
      eventBuilders['batch.resumed']({
        batchId: '12-1',
        by: 'octocat',
        via: 'terminal',
        action: 'retry',
      }),
    ];
    assert.equal(batchOf(events).decisions?.length, 1);
  });
});

describe('the decisions a rewind with no note leaves', () => {
  const events = [
    ...attemptOf('implement', 1),
    rewoundTo('implement'),
    ...attemptOf('implement', 2),
    rewoundTo('implement', 'Keep the poll as it is'),
  ];

  it('is not printed to a brewer, and takes no number', () => {
    assert.equal(
      decisionsOf(batchOf(events))?.text,
      [
        "Decision 1, the newest, a rewind's note by octocat to implement:",
        'Keep the poll as it is',
      ].join('\n'),
    );
  });

  it('prints none when every entry is a rewind with no note', () => {
    assert.equal(
      decisionsOf(batchOf([...attemptOf('implement', 1), rewoundTo('implement')])),
      undefined,
    );
  });
});

describe('the lines of the Decisions section of the status comment', () => {
  it('shows each kind of entry, and numbers all but a rewind with no note', () => {
    const events = [
      ...asking('implement', 6, [cache]),
      ...answering('implement', [{ q: cache.q, answer: 'indirect' }], { note: 'Keep it' }),
      ...attemptOf('implement', 7),
      rewoundTo('implement'),
      ...attemptOf('implement', 8),
      rewoundTo('implement', 'Start again'),
    ];
    assert.deepEqual(decisionLines(batchOf(events)), [
      '**Decisions**',
      `- Decision 1, an answer by octocat to \`implement\` \\#6: Q: ${cache.q} A: indirect`,
      "- Decision 2, an answer's note by octocat: Keep it",
      '- rewound to `implement` by octocat',
      "- Decision 3, a rewind's note by octocat to `implement`: Start again",
    ]);
  });

  it('has no line before the first entry', () => {
    assert.deepEqual(decisionLines(batchOf(attemptOf('implement', 1))), []);
  });

  it('counts the older entries past the newest twenty', () => {
    const many = Array.from({ length: 23 }, (_, at) => [
      ...attemptOf('implement', at + 1),
      rewoundTo('implement', `note ${at + 1}`),
    ]).flat();
    const lines = decisionLines(batchOf(many));
    assert.equal(lines.length, 22);
    assert.equal(lines[1], '- and 3 older entries not shown');
    assert.match(lines[2] ?? '', /Decision 4\b.*note 4$/);
    assert.match(lines.at(-1) ?? '', /Decision 23\b.*note 23$/);
  });
});
