// The exact line `foedrum stuck` shows for the stop a batch waits at, each with --note: a question's
// answers one quoted answer each in order, the open findings by number with fix and ignore, and a list
// of proposals by number or none (ADR 0469 and ADR 0908a, amended). A stop of another kind keeps its
// lines.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatStuck } from '../../src/cli/stuck.ts';
import { learningQuestion } from '../../src/engine/learning-list.ts';
import type { StuckOption, StuckReason } from '../../src/schemas/events.ts';
import type { LearningProposal } from '../../src/schemas/learning-list.ts';
import { findingsStopReason } from '../helpers/findings-stop.ts';
import { blockOf, partsOf, stateOf, stuckBatch } from '../helpers/stuck-reasons.ts';

const NOTE = '[--note "<text>"]';
const offered: StuckOption[] = ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'];
const source = { batch: '908-1', step: 'taste', attempt: 1 };
const proposed: LearningProposal[] = [
  {
    id: 'poll-needs-a-deadline',
    kind: 'rule',
    ruleKind: 'semantic',
    text: 'A poll names its deadline',
    scope: 'src/engine',
    recipe: 'nip',
    target: 'brewery',
    change: 'new',
    replaces: [],
    sources: [source],
  },
  {
    id: 'name-the-stub',
    kind: 'rule',
    ruleKind: 'semantic',
    text: 'A stub throws not implemented',
    scope: 'test',
    recipe: 'nip',
    target: 'brewery',
    change: 'new',
    replaces: [],
    sources: [source],
  },
];
const question = (q: string) => ({
  q,
  options: ['yes', 'no'],
  recommended: 'yes',
  whyBlocking: 'it decides',
});

/** The lines of `answer` that `foedrum stuck` offers a batch Stuck for `reason`. */
const answerLines = (reason: StuckReason): string[] => {
  const batch = stuckBatch(reason, offered);
  const { options } = partsOf(blockOf(formatStuck(stateOf(batch)), batch.id));
  return options.filter((line) => line.startsWith('foedrum answer 41'));
};

describe('foedrum stuck: the line of a stop that asks questions', () => {
  it('shows one quoted answer for each question, in order, and the note', () => {
    const lines = answerLines({
      kind: 'needs_input',
      stepId: 'plan',
      questions: [question('Which database?'), question('Keep the old endpoint?')],
    });
    assert.equal(lines.length, 1, lines.join('\n'));
    assert.ok(
      lines[0]?.startsWith(`foedrum answer 41 "<answer 1>" "<answer 2>" ${NOTE}`),
      lines.join('\n'),
    );
  });

  it('shows the one answer of one question', () => {
    const lines = answerLines({
      kind: 'needs_input',
      stepId: 'plan',
      questions: [question('Which database?')],
    });
    assert.equal(lines.length, 1, lines.join('\n'));
    assert.ok(lines[0]?.startsWith(`foedrum answer 41 "<answer 1>" ${NOTE}`), lines.join('\n'));
    assert.ok(!(lines[0] ?? '').includes('<answer 2>'), lines.join('\n'));
  });
});

describe('foedrum stuck: the line of a stop of proposals (ADR 0908a)', () => {
  const lines = answerLines({
    kind: 'needs_input',
    stepId: 'crop',
    questions: [learningQuestion(proposed)],
  });

  it('shows the numbers to accept and none, each with the note', () => {
    assert.equal(lines.length, 2, lines.join('\n'));
    assert.ok(
      lines.some((line) => line.startsWith(`foedrum answer 41 1,3 ${NOTE}`)),
      lines.join('\n'),
    );
    assert.ok(
      lines.some((line) => line.startsWith(`foedrum answer 41 none ${NOTE}`)),
      lines.join('\n'),
    );
  });

  it('shows no quoted answer, which a number list is not', () => {
    assert.ok(!lines.join('\n').includes('<answer'), lines.join('\n'));
  });
});

describe('foedrum stuck: the line of a stop of open findings', () => {
  const lines = answerLines(findingsStopReason());

  it('shows fix and ignore by number, the note, and that all names every open finding', () => {
    assert.equal(lines.length, 1, lines.join('\n'));
    assert.ok(
      lines[0]?.startsWith(`foedrum answer 41 fix <numbers> ignore <numbers> ${NOTE}`),
      lines.join('\n'),
    );
    assert.ok((lines[0] ?? '').includes('fix all'), lines.join('\n'));
  });
});

describe('foedrum stuck: the lines of a changed order and a refused push', () => {
  it('keep their words, which take no note: regression test', () => {
    const changed = answerLines({
      kind: 'order_changed',
      stepId: 'plan',
      changes: [{ what: 'body', by: 'stranger', at: '2026-11-10T11:00:00Z' }],
      more: 0,
      upTo: '2026-11-10T11:00:00Z',
    });
    assert.deepEqual(
      changed.map((line) => line.split(' (')[0]),
      ['foedrum answer 41 continue', 'foedrum answer 41 stop'],
    );
  });
});
