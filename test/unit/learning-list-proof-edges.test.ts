// What the mark of a rule's proof leaves out or picks when the store is not tidy (ADR 1192h): the
// proof that ended last, not the one numbered last; a proof whose source the store no longer
// holds; a proof that recorded no digests.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { learningQuestion, withProofMarks } from '../../src/engine/learning-list.ts';
import type { Event } from '../../src/schemas/events.ts';
import { cite, proposalOf } from '../helpers/learning-store.ts';
import {
  listEvents,
  proofEvents,
  RULE,
  roundProofs,
  SOURCE,
  sourceEvents,
} from '../helpers/proof-store.ts';

const optionOf = (events: Event[]): string => {
  const state = fold([...sourceEvents(), ...listEvents(), ...events]);
  const question = learningQuestion(
    [proposalOf(RULE, 'A poll needs a deadline', [SOURCE])],
    [],
    state,
  );
  return withProofMarks(question, state, roundProofs(state), 2).options[0] ?? '';
};

describe('learningQuestion: the mark of the proof that ended last (ADR 1192h)', () => {
  it('shows the proof that ended last, though an earlier one is numbered after it', () => {
    const option = optionOf([
      ...proofEvents(1, { finishedAt: '2026-10-15T13:00:00.000Z' }),
      ...proofEvents(2, { finishedAt: '2026-10-15T12:30:00.000Z', failed: 'tool crashed' }),
    ]);
    assert.match(option, /proof: mistake gone/);
    assert.doesNotMatch(option, /tool crashed/);
  });

  it('shows no mark of a proof whose source the store does not hold', () => {
    const option = optionOf(proofEvents(1, { source: cite('9-9', 'taste') }));
    assert.match(option, /^1\. rule: A poll needs a deadline/);
    assert.doesNotMatch(option, /proof/);
  });

  it('names no input of a proof that recorded no digests, and still marks it', () => {
    const option = optionOf(proofEvents(1, { read: false }));
    assert.match(option, /proof: mistake gone$/);
  });
});
