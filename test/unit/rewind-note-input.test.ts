// What the attempt a rewind schedules gets (ADR 0470): the note a person gave the rewind, as one
// tagged input of its own, as a route's input is. Pure: the events are folded.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { rewindNoteOf } from '../../src/brewers/attempt-notes.ts';
import { MAX_ROUTE_INPUT_BYTES } from '../../src/brewers/input-text.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

const deadlineAt = '2026-10-22T13:00:00.000Z';
const note = 'The Taster found the empty list unhandled; fix it before anything else';

const ordered: Event[] = [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({
    batchId: '12-1',
    recipe: 'nip',
    reason: 'label',
    source: 'label',
  }),
];

/** One attempt of `stepId` from schedule to finish. */
const attempt = (stepId: string, number: number): Event[] => {
  const ref = { batchId: '12-1', stepId, attempt: number };
  return [
    eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
    eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref }),
    eventBuilders['step.finished']({
      at: '2026-10-15T12:00:00.000Z',
      ...ref,
      outcome: { kind: 'succeeded', output: null },
    }),
  ];
};

/** A person's rewind to `stepId`, with its note when it has one, and the attempt it schedules. */
const rewound = (stepId: string, number: number, text?: string): Event[] => [
  eventBuilders['batch.rewound']({
    batchId: '12-1',
    toStepId: stepId,
    by: 'octocat',
    via: 'terminal',
    shas: { 'acme/api': 'a'.repeat(40) },
    ...(text === undefined ? {} : { note: text }),
  }),
  eventBuilders['step.scheduled']({ batchId: '12-1', stepId, attempt: number, deadlineAt }),
];

const inputOf = (events: readonly Event[], stepId: string, number: number) => {
  const batch = fold([...ordered, ...events]).batches.get('12-1');
  assert.ok(batch !== undefined);
  return rewindNoteOf(batch, { batchId: '12-1', stepId, attempt: number });
};

/** A run of a plan step and an implement step, each once, that a person can rewind. */
const ran = [...attempt('plan', 1), ...attempt('implement', 1)];

describe('rewindNoteOf (ADR 0470)', () => {
  it('gives the attempt a rewind scheduled its note as one input of its own', () => {
    const input = inputOf([...ran, ...rewound('implement', 2, note)], 'implement', 2);
    assert.ok(input !== undefined, 'the rewound attempt gets no rewind input');
    assert.equal(input.name, 'rewind');
    assert.deepEqual(input.source, { kind: 'rewind', step: 'implement' });
    assert.ok(input.text.includes(note), input.text);
  });

  it('gives an attempt a rewind with no note scheduled nothing', () => {
    assert.equal(inputOf([...ran, ...rewound('implement', 2)], 'implement', 2), undefined);
  });

  it('gives the attempts the step ran before the rewind nothing', () => {
    const events = [...ran, ...rewound('implement', 2, note)];
    assert.equal(inputOf(events, 'implement', 1), undefined);
  });

  it('gives a step the rewind did not go to nothing', () => {
    const events = [...ran, ...rewound('implement', 2, note)];
    assert.equal(inputOf(events, 'plan', 1), undefined);
  });

  it("carries the latest rewind's note, never an earlier one's", () => {
    const first = 'Start from the order again';
    const input = inputOf(
      [
        ...ran,
        ...rewound('implement', 2, first),
        eventBuilders['step.started']({
          at: '2026-10-15T12:00:00.000Z',
          batchId: '12-1',
          stepId: 'implement',
          attempt: 2,
        }),
        eventBuilders['step.finished']({
          at: '2026-10-15T12:00:00.000Z',
          batchId: '12-1',
          stepId: 'implement',
          attempt: 2,
          outcome: { kind: 'succeeded', output: null },
        }),
        ...rewound('implement', 3, note),
      ],
      'implement',
      3,
    );
    assert.ok(input !== undefined);
    assert.ok(input.text.includes(note), input.text);
    assert.ok(!input.text.includes(first), input.text);
  });

  it('cuts a long note to the most a route input holds, never half a character', () => {
    const long = `${'€'.repeat(100_000)} the end`;
    const input = inputOf([...ran, ...rewound('implement', 2, long)], 'implement', 2);
    assert.ok(input !== undefined);
    assert.ok(Buffer.byteLength(input.text) <= MAX_ROUTE_INPUT_BYTES, `${input.text.length} chars`);
    assert.ok(input.text.includes('€'.repeat(100)), 'the start of the note stays');
    const replacement = String.fromCharCode(0xfffd);
    assert.ok(!input.text.includes(replacement), 'no character is cut in half');
    assert.ok(!input.text.includes('the end'), 'the end of the note is cut');
  });

  it('leaves out a line of the note that looks like a secret, and keeps the others', () => {
    // Built at run time: the scan reads this file's lines as any other's.
    const looksLikeKey = ['ghp', 'a1B2c3D4e5'.repeat(4)].join('_');
    const text = ['Fix the flag first', `Use ${looksLikeKey} to push`, 'Then run the tests'].join(
      '\n',
    );
    const input = inputOf([...ran, ...rewound('implement', 2, text)], 'implement', 2);
    assert.ok(input !== undefined);
    assert.ok(!input.text.includes(looksLikeKey), 'the secret reached the prompt');
    assert.ok(input.text.includes('Fix the flag first'), input.text);
    assert.ok(input.text.includes('Then run the tests'), input.text);
  });

  it('keeps a line of the note that names a full commit hash, as a review line does (ADR 0481)', () => {
    const sha = 'a1b2c3d4e5'.repeat(4);
    const line = `Keep the fix from ${sha}, redo only the tests`;
    const text = ['Start from the commit below', line, 'Then run the tests'].join('\n');
    const input = inputOf([...ran, ...rewound('implement', 2, text)], 'implement', 2);
    assert.ok(input !== undefined);
    assert.equal(input.text, text);
  });

  it('still leaves out a line with a hexadecimal word longer than a commit hash: regression test', () => {
    const sha256 = 'a1b2c3d4e5f60718'.repeat(4);
    const text = ['Fix the flag first', `Use ${sha256} to push`, 'Then run the tests'].join('\n');
    const input = inputOf([...ran, ...rewound('implement', 2, text)], 'implement', 2);
    assert.ok(input !== undefined);
    assert.ok(!input.text.includes(sha256), 'the long hexadecimal word reached the prompt');
    assert.ok(input.text.includes('Fix the flag first'), input.text);
    assert.ok(input.text.includes('Then run the tests'), input.text);
  });

  it("names the rewind note in the cut line of a long note, never the route input's limit (ADR 0481)", () => {
    const long = `${'€'.repeat(100_000)} the end`;
    const input = inputOf([...ran, ...rewound('implement', 2, long)], 'implement', 2);
    assert.ok(input !== undefined);
    const cut = /\n\[cut: [^\]\n]*\]$/.exec(input.text)?.[0];
    assert.ok(cut !== undefined, 'the note ends with a cut line');
    assert.ok(cut.includes('rewind note'), cut);
    assert.ok(!cut.includes('route input'), cut);
    assert.ok(cut.includes(`${MAX_ROUTE_INPUT_BYTES} bytes`), cut);
  });
});
