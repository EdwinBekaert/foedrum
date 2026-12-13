// What the mark of a rule's proof says of a proof that did not end with a result (ADR 1192h): one
// that stopped to ask a question, or ended blocked, ran no further, so it never says the mistake is
// gone. Folded events; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { learningQuestion, withProofMarks } from '../../src/engine/learning-list.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import { cite, proposalOf } from '../helpers/learning-store.ts';
import {
  listEvents,
  proofEvents,
  RULE,
  roundProofs,
  SOURCE,
  sourceEvents,
} from '../helpers/proof-store.ts';

/** The events of a source and a proof of it, whose attempt ended with `outcome`. */
const optionEndedWith = (outcome: StepOutcome): string => {
  const events: Event[] = [
    ...sourceEvents(),
    ...listEvents(),
    ...proofEvents(1).map((event) =>
      event.type === 'step.finished' ? { ...event, outcome } : event,
    ),
  ];
  const state = fold(events);
  const question = learningQuestion(
    [proposalOf(RULE, 'A poll needs a deadline', [cite(SOURCE.batch, SOURCE.step)])],
    [],
    state,
  );
  return withProofMarks(question, state, roundProofs(state), 2).options[0] ?? '';
};

describe('learningQuestion: the mark of a proof that did not end with a result (ADR 1192h)', () => {
  it('says a proof that asked a question ran no further, never that the mistake is gone', () => {
    const option = optionEndedWith({
      kind: 'needs_input',
      questions: [
        { q: 'Which file?', options: ['a', 'b'], recommended: 'a', whyBlocking: 'Two fit' },
      ],
    });
    assert.match(option, /proof: stopped to ask a question$/);
    assert.doesNotMatch(option, /mistake gone|mistake again/);
  });

  it('quotes the reason of a proof that ended blocked, never says the mistake is gone', () => {
    const option = optionEndedWith({
      kind: 'failed',
      retryable: false,
      reason: 'blocked (environment): the tests need a database',
    });
    assert.match(option, /proof: "blocked \(environment\): the tests need a database"$/);
    assert.doesNotMatch(option, /mistake gone|mistake again/);
  });
});
